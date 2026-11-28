import Anthropic from '@anthropic-ai/sdk';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';

/**
 * Single-shot text transport: given a prompt and a model id, return the model's
 * raw text. The judge and `gen` are built on this shape. It supports two transports:
 *
 *  - {@link createAnthropicTransport} — the official Messages API via
 *    `@anthropic-ai/sdk`. This is the default transport and requires `ANTHROPIC_API_KEY`.
 *  - {@link createClaudeAgentTransport} — routes through the Claude Agent SDK,
 *    reusing whatever authentication Claude Code itself uses (subscription or
 *    key). Lets key-less Claude Code users run `llm_rubric` checks.
 *
 * Both pin the model explicitly (reproducibility) and surface any failure as
 * the caller's typed layer error. API keys/credentials come from the
 * environment only — never from suite or config files.
 */
export type SingleShotTransport = (prompt: string, model: string, signal?: AbortSignal) => Promise<string>;

/**
 * Shared single-shot Messages API transport used by the judge and `gen`.
 * The SDK retries 429/5xx/connection errors automatically (max_retries
 * default 2). API keys come from the
 * environment only. Callers supply their layer's typed error.
 */
export function createAnthropicTransport(
  wrapError: (message: string) => Error,
): SingleShotTransport {
  let client: Anthropic;
  try {
    client = new Anthropic();
  } catch (err) {
    // e.g. no ANTHROPIC_API_KEY in the environment — a clear, typed infra error.
    throw wrapError((err as Error).message);
  }
  return async (prompt, model, signal) => {
    let response: Anthropic.Message;
    try {
      response = await client.messages.create({
        model,
        max_tokens: 8192,
        messages: [{ role: 'user', content: prompt }],
      }, ...(signal ? [{signal}] : []));
    } catch (err) {
      // Anything that prevents getting a response — API errors, connection
      // failures, missing credentials — is an infra failure of this layer.
      throw wrapError(`API call failed (${model}): ${(err as Error).message}`);
    }
    if (response.stop_reason === 'refusal') {
      throw wrapError(`model ${model} refused the request`);
    }
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    if (text.trim() === '') {
      throw wrapError(`model ${model} returned an empty response`);
    }
    return text;
  };
}

/**
 * Neutral system prompt for the Agent SDK transport. The Agent SDK otherwise
 * injects the full Claude Code coding-assistant system prompt; a minimal
 * evaluator framing keeps behaviour close to the Messages API path, where the
 * self-contained judge/gen instruction is the only guidance the model sees.
 */
const AGENT_TRANSPORT_SYSTEM_PROMPT =
  'You are an assistant inside an automated evaluation harness. Follow the user message exactly and reply only in the format it requests. Do not use any tools.';

/**
 * Single-shot transport over the Claude Agent SDK. Runs one
 * bare model turn — no subagent, no tools — reusing Claude Code's own
 * authentication so users without an `ANTHROPIC_API_KEY` can still judge.
 * The model is pinned (`options.model`) and settings are isolated
 * (`settingSources: []`) for reproducibility, exactly like the adapter.
 */
export function createClaudeAgentTransport(
  wrapError: (message: string) => Error,
): SingleShotTransport {
  return async (prompt, model, signal) => {
    signal?.throwIfAborted();
    const abortController = new AbortController();
    const stop = () => abortController.abort();
    signal?.addEventListener('abort', stop, { once: true });
    let result: SDKResultMessage | null = null;
    try {
      const q = query({
        prompt,
        options: {
          model,
          abortController,
          systemPrompt: AGENT_TRANSPORT_SYSTEM_PROMPT,
          allowedTools: [],
          maxTurns: 1,
          settingSources: [],
          permissionMode: 'bypassPermissions',
        },
      });
      for await (const message of q) {
        if (message.type === 'result') {
          result = message;
        }
      }
    } catch (err) {
      throw wrapError(`Agent SDK call failed (${model}): ${(err as Error).message}`);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    if (result === null) {
      throw wrapError(`Agent SDK call (${model}) ended without a result`);
    }
    if (result.subtype !== 'success') {
      throw wrapError(`Agent SDK call (${model}) returned no answer (${result.subtype})`);
    }
    const text = result.result;
    if (text.trim() === '') {
      throw wrapError(`model ${model} returned an empty response`);
    }
    return text;
  };
}
