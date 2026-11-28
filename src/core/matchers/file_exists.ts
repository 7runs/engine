import { existsSync } from 'node:fs';
import path from 'node:path';
import type { MatchResult, MatcherContext } from './types.js';

/**
 * Passes when the given path exists inside the invocation's sandbox directory.
 * The path is resolved relative to the sandbox and must stay within it — a path
 * that escapes the sandbox (via `..`) fails rather than probing the host FS.
 */
export function fileExists(relPath: string, ctx: MatcherContext): MatchResult {
  const resolved = path.resolve(ctx.sandbox, relPath);
  const withinSandbox =
    resolved === ctx.sandbox || resolved.startsWith(ctx.sandbox + path.sep);

  if (!withinSandbox) {
    return {
      matcher: 'file_exists',
      passed: false,
      message: `path escapes the sandbox: ${relPath}`,
    };
  }

  const passed = existsSync(resolved);
  return {
    matcher: 'file_exists',
    passed,
    ...(passed ? {} : { message: `file does not exist in sandbox: ${relPath}` }),
  };
}
