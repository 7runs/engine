/**
 * Typed error classes, one per layer. The CLI maps these to process exit codes:
 *   0 ok · 1 run failures/regressions · 2 usage/validation error · 3 infra error
 */

/** Raised when a suite file cannot be read, parsed, or fails schema validation. */
export class SuiteValidationError extends Error {
  public override readonly name = 'SuiteValidationError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * Raised for infrastructure-level failures while invoking the agent under test
 * (e.g. the process could not be spawned, a network/5xx error). These are the
 * ONLY failures the runner is allowed to retry — agent wrong answers are never
 * retried, since that would corrupt the reliability statistics.
 */
export class AdapterError extends Error {
  public override readonly name = 'AdapterError';
  constructor(message: string) {
    super(message);
  }
}

/** Raised for invalid command-line usage (bad flag values, missing arguments). */
export class UsageError extends Error {
  public override readonly name = 'UsageError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * Raised when the LLM judge fails at the infrastructure level: API errors after
 * the SDK's retries, a refusal, or an unparseable verdict. Judge failures are
 * never silently recorded as pass/fail — that would corrupt the statistics.
 */
export class JudgeError extends Error {
  public override readonly name = 'JudgeError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * Raised when `7runs gen` cannot obtain usable draft cases from the model
 * (API failure, or unusable output after the bounded retry).
 */
export class GenError extends Error {
  public override readonly name = 'GenError';
  constructor(message: string) {
    super(message);
  }
}

/** Raised when the project-level `7runs.yaml` cannot be parsed or fails validation. */
export class ConfigValidationError extends Error {
  public override readonly name = 'ConfigValidationError';
  constructor(message: string) {
    super(message);
  }
}
