import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { AgentDefinition, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { parse as parseYaml } from 'yaml';
import { AdapterError } from '../errors.js';
import type { ClaudeAgentAdapterConfig } from '../core/suite.js';
import type { Adapter, AdapterInput, InvokeContext, InvokeResult, TokenUsage } from './types.js';

/**
 * Invokes a Claude Code subagent (a `.md` definition with YAML frontmatter)
 * headlessly via @anthropic-ai/claude-agent-sdk.
 *
 * Execution model:
 *  - the subagent file is parsed once in prepare(): frontmatter (name,
 *    description, tools, model) + body (system prompt) → an SDK AgentDefinition;
 *  - each invocation runs `query()` AS that agent, with the per-invocation
 *    sandbox as cwd, `bypassPermissions` (the sandbox is disposable), and
 *    `settingSources: []` so user/project settings can't leak into the run —
 *    reproducibility depends on the suite being the whole configuration;
 *  - the timeout aborts the query; a timeout is a recorded result, not an error;
 *  - SDK/spawn-level failures throw {@link AdapterError} (retryable infra);
 *    agent-level errors (max turns, execution error) are recorded results —
 *    retrying them would corrupt the statistics.
 *
 * API keys come from the environment (ANTHROPIC_API_KEY) only — never from
 * suite or config files.
 */

/** Parsed subagent definition file. */
export interface SubagentFile {
  name: string;
  description: string;
  prompt: string;
  tools?: string[];
  model?: string;
}

/** Parse a Claude Code subagent `.md`: `---` YAML frontmatter + prompt body. */
export function parseSubagentFile(content: string, sourcePath: string): SubagentFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (match === null) {
    throw new AdapterError(
      `subagent file '${sourcePath}' has no YAML frontmatter (expected '---' delimited header)`,
    );
  }
  let front: unknown;
  try {
    front = parseYaml(match[1] as string);
  } catch (err) {
    throw new AdapterError(
      `subagent file '${sourcePath}' has invalid YAML frontmatter: ${(err as Error).message}`,
    );
  }
  if (front === null || typeof front !== 'object') {
    throw new AdapterError(`subagent file '${sourcePath}' frontmatter is not a mapping`);
  }
  const fm = front as Record<string, unknown>;
  const name = typeof fm.name === 'string' && fm.name.trim() !== '' ? fm.name.trim() : undefined;
  if (name === undefined) {
    throw new AdapterError(`subagent file '${sourcePath}' frontmatter is missing 'name'`);
  }
  const description = typeof fm.description === 'string' ? fm.description : '';
  const prompt = (match[2] as string).trim();
  if (prompt === '') {
    throw new AdapterError(`subagent file '${sourcePath}' has an empty prompt body`);
  }

  // `tools` may be a comma-separated string (Claude Code convention) or a list.
  let tools: string[] | undefined;
  if (typeof fm.tools === 'string') {
    tools = fm.tools
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t !== '');
  } else if (Array.isArray(fm.tools)) {
    tools = fm.tools.filter((t): t is string => typeof t === 'string');
  }

  const model = typeof fm.model === 'string' && fm.model.trim() !== '' ? fm.model.trim() : undefined;

  return {
    name,
    description,
    prompt,
    ...(tools !== undefined && tools.length > 0 ? { tools } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

export class ClaudeAgentAdapter implements Adapter {
  public readonly type = 'claude-agent';
  private subagent: SubagentFile | null = null;
  private agentPath: string;

  constructor(private readonly config: ClaudeAgentAdapterConfig) {
    // Path-like agent references resolve against the invocation directory.
    this.agentPath = path.resolve(process.cwd(), config.agent);
  }

  public async prepare(): Promise<void> {
    let content: string;
    try {
      content = readFileSync(this.agentPath, 'utf8');
    } catch (err) {
      throw new AdapterError(
        `cannot read subagent file '${this.config.agent}': ${(err as Error).message}`,
      );
    }
    this.subagent = parseSubagentFile(content, this.config.agent);
  }

  public async invoke(input: AdapterInput, ctx: InvokeContext): Promise<InvokeResult> {
    if (this.subagent === null) {
      await this.prepare();
    }
    const subagent = this.subagent as SubagentFile;

    const model = this.config.model ?? subagent.model;
    const definition: AgentDefinition = {
      description: subagent.description || `Agent under test: ${subagent.name}`,
      prompt: subagent.prompt,
      ...(subagent.tools !== undefined ? { tools: subagent.tools } : {}),
      ...(model !== undefined ? { model } : {}),
    };

    // The case's input files are already copied into the sandbox (= cwd);
    // name them so the agent knows what to read.
    const prompt =
      input.files.length > 0
        ? `${input.prompt}\n\nInput files in your working directory: ${input.files.join(', ')}`
        : input.prompt;

    const abort = new AbortController();
    ctx.signal?.throwIfAborted();
    const stop = () => abort.abort();
    ctx.signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => abort.abort(), ctx.timeoutMs);
    let timedOut = false;
    abort.signal.addEventListener('abort', () => {
      timedOut = true;
    });

    const transcript: unknown[] = [];
    let result: SDKResultMessage | null = null;
    const started = performance.now();

    try {
      const q = query({
        prompt,
        options: {
          cwd: ctx.sandbox,
          agents: { [subagent.name]: definition },
          agent: subagent.name,
          permissionMode: 'bypassPermissions',
          settingSources: [],
          abortController: abort,
          ...(this.config.max_turns !== undefined ? { maxTurns: this.config.max_turns } : {}),
        },
      });
      for await (const message of q) {
        // Persist the full message stream for reproducibility/auditability.
        transcript.push(message);
        if (message.type === 'result') {
          result = message;
        }
      }
    } catch (err) {
      if (timedOut) {
        // The abort raced the stream — a timeout is a recorded result.
        return {
          output: '',
          status: 'timeout',
          error: {
            message: `agent timed out after ${ctx.timeoutMs}ms`,
            error_code: 'timeout',
          },
          exitCode: null,
          timedOut: true,
          durationMs: Math.round(performance.now() - started),
          raw: { messages: transcript, timeoutMs: ctx.timeoutMs },
        };
      }
      throw new AdapterError(
        `claude-agent invocation failed for '${this.config.agent}': ${(err as Error).message}`,
      );
    } finally {
      ctx.signal?.removeEventListener('abort', stop);
      clearTimeout(timer);
    }

    if (result === null) {
      if (timedOut) {
        return {
          output: '',
          status: 'timeout',
          error: {
            message: `agent timed out after ${ctx.timeoutMs}ms`,
            error_code: 'timeout',
          },
          exitCode: null,
          timedOut: true,
          durationMs: Math.round(performance.now() - started),
          raw: { messages: transcript, timeoutMs: ctx.timeoutMs },
        };
      }
      throw new AdapterError(
        `claude-agent invocation for '${this.config.agent}' ended without a result message`,
      );
    }

    const usage: TokenUsage = {
      input_tokens: result.usage.input_tokens,
      output_tokens: result.usage.output_tokens,
      ...(model !== undefined ? { model } : resultModel(result)),
    };

    // Agent-level failures (max turns, execution error) are real, recordable
    // outcomes — NEVER retried. The SDK's total_cost_usd is stored in the
    // transcript for audit. Metrics use the token counts and configured price table.
    const output = result.subtype === 'success' ? result.result : '';
    const succeeded = result.subtype === 'success' && !result.is_error;

    return {
      output,
      status: succeeded ? 'ok' : 'agent_error',
      ...(succeeded
        ? {}
        : {
            error: {
              message: `claude-agent ended with subtype '${result.subtype}'`,
              error_code: result.subtype,
            },
          }),
      usage,
      exitCode: result.is_error ? 1 : 0,
      timedOut: false,
      durationMs: Math.round(performance.now() - started),
      raw: {
        messages: transcript,
        subtype: result.subtype,
        num_turns: result.num_turns,
        total_cost_usd: result.total_cost_usd,
        modelUsage: result.modelUsage,
        ...(result.subtype !== 'success' ? { errors: result.errors } : {}),
      },
    };
  }
}

/** Best-effort main-model id from the SDK's per-model usage breakdown. */
function resultModel(result: SDKResultMessage): { model?: string } {
  const models = Object.keys(result.modelUsage);
  const first = models[0];
  return first !== undefined ? { model: first } : {};
}
