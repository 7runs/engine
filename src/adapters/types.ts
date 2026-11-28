/**
 * The Adapter interface is the ONLY contract `core/` knows about. Core never
 * imports adapter internals — it depends solely on this file.
 */

/** Token usage optionally reported by an adapter, for cost metrics. */
export interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  model?: string;
}

/** The resolved input handed to an adapter for a single invocation. */
export interface AdapterInput {
  /** The prompt text for this case. */
  prompt: string;
  /**
   * Basenames of the case's input files, already copied into the sandbox
   * directory. The agent runs with the sandbox as its working directory.
   */
  files: string[];
  /** Stable case id, exposed to generic adapters for correlation. */
  caseId?: string;
  /** Zero-based repetition index, exposed to generic adapters for correlation. */
  runIndex?: number;
}

/** Per-invocation context. */
export interface InvokeContext {
  signal?: AbortSignal;
  /** Absolute path to a fresh working directory for this single invocation. */
  sandbox: string;
  /** Hard wall-clock timeout for this invocation, in milliseconds. */
  timeoutMs: number;
}

/** Provider-independent outcome of one agent invocation. */
export type AdapterStatus = 'ok' | 'agent_error' | 'infra_error' | 'timeout';

/** Structured reason for a non-ok adapter outcome. */
export interface AdapterErrorInfo {
  message: string;
  error_code: string;
}

/** The normalized result of one agent invocation. */
export interface InvokeResult {
  /** The agent's final output text. */
  output: string;
  /** Normalized status; only infra_error is retryable. */
  status: AdapterStatus;
  /** Present for every non-ok result. */
  error?: AdapterErrorInfo;
  /** Adapter-measured invocation time, excluding matchers and judges. */
  durationMs?: number;
  /** Token usage, when the adapter can report it (`shell` cannot → undefined). */
  usage?: TokenUsage;
  /** Tool calls or intermediate steps when the agent exposes them. */
  trace?: unknown;
  /** Adapter-native response retained for reproducibility. */
  raw?: unknown;
  /** Optional full transcript/raw record for auditability. */
  transcript?: unknown;
  /** Process exit code when applicable; null if the process never exited normally. */
  exitCode?: number | null;
  /** True if the invocation was killed by the timeout. */
  timedOut?: boolean;
}

/** How 7runs invokes the agent under test. */
export interface Adapter {
  /** Adapter kind, e.g. `"shell"`, `"command"`, or `"http"`. */
  readonly type: string;
  /** One-time setup before any invocation (validate config, warm up, etc.). */
  prepare(): Promise<void>;
  /**
   * Invoke the agent once. Wiring errors fail fast; infra_error is the only
   * retryable result. Wrong answers, agent errors, and timeouts are recorded.
   */
  invoke(input: AdapterInput, ctx: InvokeContext): Promise<InvokeResult>;
}
