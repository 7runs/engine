import type { MatchResult } from './types.js';

/** Passes when the agent output contains the given substring. */
export function contains(output: string, needle: string): MatchResult {
  const passed = output.includes(needle);
  return {
    matcher: 'contains',
    passed,
    ...(passed ? {} : { message: `output did not contain: ${JSON.stringify(needle)}` }),
  };
}
