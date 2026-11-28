import type { CheckConfig, DeterministicCheckConfig } from './schema.js';
import type { MatchResult, MatcherContext } from './types.js';
import { equals } from './equals.js';
import { contains } from './contains.js';
import { notContains } from './not_contains.js';
import { regex } from './regex.js';
import { jsonSchema } from './json_schema.js';
import { jsonPathEquals } from './json_path_equals.js';
import { fileExists } from './file_exists.js';

export type { MatchResult, MatcherContext } from './types.js';
export type { CheckConfig, DeterministicCheckConfig, LlmRubricCheckConfig } from './schema.js';

/** Type guard: is this check the model-based `llm_rubric` matcher? */
export function isLlmRubricCheck(check: CheckConfig): check is { llm_rubric: string } {
  return 'llm_rubric' in check;
}

/** Apply a single deterministic check to the agent output. */
export function runCheck(
  check: DeterministicCheckConfig,
  output: string,
  ctx: MatcherContext,
): MatchResult {
  if ('equals' in check) {
    return equals(output, check.equals);
  }
  if ('contains' in check) {
    return contains(output, check.contains);
  }
  if ('not_contains' in check) {
    return notContains(output, check.not_contains);
  }
  if ('regex' in check) {
    return regex(output, check.regex);
  }
  if ('json_schema' in check) {
    return jsonSchema(output, check.json_schema);
  }
  if ('json_path_equals' in check) {
    return jsonPathEquals(output, check.json_path_equals);
  }
  if ('file_exists' in check) {
    return fileExists(check.file_exists, ctx);
  }
  // Unreachable: the zod union guarantees exactly one known key.
  throw new Error('unknown check configuration');
}

/** Apply every deterministic check to the output, preserving order. */
export function runChecks(
  checks: readonly DeterministicCheckConfig[],
  output: string,
  ctx: MatcherContext,
): MatchResult[] {
  return checks.map((check) => runCheck(check, output, ctx));
}
