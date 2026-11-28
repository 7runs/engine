import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { SuiteValidationError } from '../errors.js';
import { checkSchema, deterministicCheckSchema } from './matchers/schema.js';

/**
 * Suite schema. Adapters: `claude-agent`, `command`, `http`, and legacy `shell`. Checks: the deterministic
 * matchers plus `llm_rubric` (LLM judge, double-judged). `positive_when` defines
 * the agent's "positive" verdict for precision/recall over labeled cases.
 * Unknown keys are rejected (`.strict()`) so typos fail loudly instead of being
 * silently ignored.
 */

const shellAdapterSchema = z
  .object({
    type: z.literal('shell'),
    /** Executable to run. */
    command: z.string().min(1),
    /** Arguments; each may contain `{{prompt}}` and `{{files}}` templates. */
    args: z.array(z.string()).default([]),
    /** How the prompt is delivered to the process. */
    prompt_via: z.enum(['stdin', 'argv']).default('stdin'),
    /** Extra environment variables merged over the parent process env. */
    env: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const claudeAgentAdapterSchema = z
  .object({
    type: z.literal('claude-agent'),
    /**
     * Path to a Claude Code subagent definition (`.md` with YAML frontmatter),
     * resolved relative to the 7runs invocation directory.
     */
    agent: z.string().min(1),
    /** Model override; defaults to the subagent frontmatter's model, else the SDK default. */
    model: z.string().min(1).optional(),
    /** Hard cap on agent turns per invocation (safety valve; SDK default otherwise). */
    max_turns: z.number().int().positive().optional(),
  })
  .strict();

const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;
const DEFAULT_MAX_REQUEST_BYTES = 10_485_760;

/** Safe generic bridge for local CLIs and SDK wrapper scripts. */
const commandAdapterSchema = z
  .object({
    type: z.literal('command'),
    /** True argv array; never interpreted by a shell. */
    command: z.array(z.string().min(1)).min(1),
    /** Working directory; defaults to the per-invocation sandbox. */
    cwd: z.string().min(1).optional(),
    /** Only these parent environment variables are copied to the child. */
    env_passthrough: z.array(z.string().min(1)).default([]),
    /** Text sends the prompt; json sends the documented request envelope. */
    input_format: z.enum(['text', 'json']).default('text'),
    /** Text treats stdout as the answer; json reads a normalized envelope. */
    output_format: z.enum(['text', 'json']).default('text'),
    response_path: z.string().min(1).default('output'),
    usage_path: z.string().min(1).default('usage'),
    trace_path: z.string().min(1).optional(),
    max_output_bytes: z.number().int().positive().default(DEFAULT_MAX_OUTPUT_BYTES),
  })
  .strict();

/** Generic bridge for hosted or local HTTP agent endpoints. */
const httpAdapterSchema = z
  .object({
    type: z.literal('http'),
    url: z.string().url(),
    /** Agent invocations require a request body; GET/DELETE are intentionally excluded. */
    method: z.enum(['POST', 'PUT', 'PATCH']).default('POST'),
    /** Header values may reference secrets as ${ENV_VAR}. */
    headers: z.record(z.string(), z.string()).optional(),
    response_format: z.enum(['json', 'text']).default('json'),
    response_path: z.string().min(1).default('output'),
    usage_path: z.string().min(1).default('usage'),
    model_path: z.string().min(1).default('model'),
    trace_path: z.string().min(1).optional(),
    /**
     * The only HTTP statuses classified as retryable infrastructure failures.
     * No returned status, including 5xx, is retryable unless listed here.
     */
    retry_statuses: z.array(z.number().int().min(100).max(599)).default([]),
    max_response_bytes: z.number().int().positive().default(DEFAULT_MAX_OUTPUT_BYTES),
    max_request_bytes: z.number().int().positive().default(DEFAULT_MAX_REQUEST_BYTES),
  })
  .strict();

const adapterSchema = z.discriminatedUnion('type', [
  shellAdapterSchema,
  claudeAgentAdapterSchema,
  commandAdapterSchema,
  httpAdapterSchema,
]);

const inputSchema = z
  .object({
    prompt: z.string(),
    /** Files (relative to the suite dir) copied into the sandbox per invocation. */
    files: z.array(z.string()).default([]),
  })
  .strict();

const caseSchema = z
  .object({
    id: z.string().min(1),
    input: inputSchema,
    checks: z.array(checkSchema).min(1),
    /** For precision/recall over labeled cases. */
    label: z.enum(['positive', 'negative']).optional(),
    tags: z.array(z.string()).default([]),
  })
  .strict();

const defaultsSchema = z
  .object({
    reps: z.number().int().positive().optional(),
    concurrency: z.number().int().positive().optional(),
    timeout_s: z.number().positive().optional(),
    /** Judge model for llm_rubric checks; overrides 7runs.yaml and the built-in default. */
    judge_model: z.string().min(1).optional(),
    /**
     * Judge transport for llm_rubric checks: `messages` (official
     * Messages API, needs ANTHROPIC_API_KEY) or `claude-agent` (Claude Agent SDK,
     * reuses Claude Code auth). Overrides 7runs.yaml; defaults to `messages`.
     */
    judge_transport: z.enum(['messages', 'claude-agent']).optional(),
  })
  .strict()
  .default({});

const suiteSchema = z
  .object({
    name: z.string().min(1),
    adapter: adapterSchema,
    defaults: defaultsSchema,
    /**
     * Defines the agent's "positive" verdict for precision/recall: a single
     * deterministic matcher applied to each execution's output.
     */
    positive_when: deterministicCheckSchema.optional(),
    cases: z.array(caseSchema).min(1),
  })
  .strict()
  .superRefine((suite, ctx) => {
    const seen = new Set<string>();
    suite.cases.forEach((c, i) => {
      if (seen.has(c.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `duplicate case id: ${c.id}`,
          path: ['cases', i, 'id'],
        });
      }
      seen.add(c.id);
    });
  });

export type ShellAdapterConfig = z.infer<typeof shellAdapterSchema>;
export type ClaudeAgentAdapterConfig = z.infer<typeof claudeAgentAdapterSchema>;
export type CommandAdapterConfig = z.infer<typeof commandAdapterSchema>;
export type HttpAdapterConfig = z.infer<typeof httpAdapterSchema>;
export type AdapterConfig = z.infer<typeof adapterSchema>;
export type CaseInput = z.infer<typeof inputSchema>;
export type SuiteCase = z.infer<typeof caseSchema>;
export type Suite = z.infer<typeof suiteSchema>;

/** A validated suite together with the directory its file lives in. */
export interface LoadedSuite {
  suite: Suite;
  /** Absolute directory of the suite file — the root for resolving input files. */
  suiteDir: string;
  /** Absolute path to the suite file. */
  suitePath: string;
}

/** Validate a bare list of cases (used by `gen` to check LLM proposals). */
export function parseCaseList(raw: unknown, source = '<inline>'): SuiteCase[] {
  const result = z.array(caseSchema).min(1).safeParse(raw);
  if (!result.success) {
    throw new SuiteValidationError(formatZodError(result.error, source));
  }
  return result.data;
}

/** Parse an already-loaded object into a validated {@link Suite}. */
export function parseSuite(raw: unknown, source = '<inline>'): Suite {
  const result = suiteSchema.safeParse(raw);
  if (!result.success) {
    throw new SuiteValidationError(formatZodError(result.error, source));
  }
  return result.data;
}

/** Load, parse (YAML), and validate a suite from disk. */
export function loadSuite(suitePath: string): LoadedSuite {
  const abs = path.resolve(suitePath);

  let text: string;
  try {
    text = readFileSync(abs, 'utf8');
  } catch (err) {
    throw new SuiteValidationError(`cannot read suite file '${suitePath}': ${(err as Error).message}`);
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new SuiteValidationError(`invalid YAML in '${suitePath}': ${(err as Error).message}`);
  }

  const suite = parseSuite(raw, suitePath);
  return { suite, suiteDir: path.dirname(abs), suitePath: abs };
}

function formatZodError(error: z.ZodError, source: string): string {
  const lines = error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `  • ${where}: ${issue.message}`;
  });
  return `invalid suite '${source}':\n${lines.join('\n')}`;
}
