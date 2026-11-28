import type { MatchResult } from './types.js';

/** Passes when the agent output does NOT contain the given substring. */
export function notContains(output: string, needle: string): MatchResult {
  const passed = !output.includes(needle);
  return {
    matcher: 'not_contains',
    passed,
    ...(passed ? {} : { message: `output unexpectedly contained: ${JSON.stringify(needle)}` }),
  };
}
