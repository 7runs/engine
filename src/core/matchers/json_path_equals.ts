import { isDeepStrictEqual } from 'node:util';
import type { MatchResult } from './types.js';
import { getPath } from './jsonpath.js';

/** Passes when the value at `path` in the JSON output deep-equals `expected`. */
export function jsonPathEquals(
  output: string,
  // `value` is typed optional because it is validated as `z.unknown()`, but the
  // suite schema's refine guarantees the key is present at runtime.
  arg: { path: string; value?: unknown },
): MatchResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return {
      matcher: 'json_path_equals',
      passed: false,
      message: 'output is not valid JSON',
    };
  }

  let lookup;
  try {
    lookup = getPath(parsed, arg.path);
  } catch (err) {
    return {
      matcher: 'json_path_equals',
      passed: false,
      message: (err as Error).message,
    };
  }

  if (!lookup.found) {
    return {
      matcher: 'json_path_equals',
      passed: false,
      message: `no value found at path: ${arg.path}`,
    };
  }

  const passed = isDeepStrictEqual(lookup.value, arg.value);
  return {
    matcher: 'json_path_equals',
    passed,
    ...(passed
      ? {}
      : {
          message: `value at ${arg.path} did not equal expected`,
          details: { expected: arg.value, actual: lookup.value },
        }),
  };
}
