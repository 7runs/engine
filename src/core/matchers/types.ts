/** The outcome of a single matcher applied to an agent's output. */
export interface MatchResult {
  /** Matcher name, e.g. `"regex"`. */
  matcher: string;
  /** Whether the check passed. */
  passed: boolean;
  /** Human-readable explanation, present when the check fails. */
  message?: string;
  /** Structured detail for the run record (expected/actual, validation errors). */
  details?: unknown;
}

/** Context a matcher may need beyond the raw output. */
export interface MatcherContext {
  /** Absolute path to the invocation's sandbox directory (for `file_exists`). */
  sandbox: string;
  /** The case id, for error messages. */
  caseId: string;
}
