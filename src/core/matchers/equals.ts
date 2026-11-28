import type { MatchResult } from './types.js';

/** Passes when the agent output is exactly equal to the expected string. */
export function equals(output: string, expected: string): MatchResult {
  const passed = output === expected;
  return {
    matcher: 'equals',
    passed,
    ...(passed ? {} : { message: 'output did not exactly equal expected', details: { expected, actual: output } }),
  };
}
