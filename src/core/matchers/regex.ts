import type { MatchResult } from './types.js';
import type { RegexArg } from './schema.js';

/** Passes when the agent output matches the given regular expression. */
export function regex(output: string, arg: RegexArg): MatchResult {
  const pattern = typeof arg === 'string' ? arg : arg.pattern;
  const flags = typeof arg === 'string' ? '' : (arg.flags ?? '');

  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch (err) {
    return {
      matcher: 'regex',
      passed: false,
      message: `invalid regular expression: ${(err as Error).message}`,
    };
  }

  const passed = re.test(output);
  return {
    matcher: 'regex',
    passed,
    ...(passed ? {} : { message: `output did not match /${pattern}/${flags}` }),
  };
}
