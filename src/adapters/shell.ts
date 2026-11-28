import { killTree } from './kill-tree.js';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { execa } from 'execa';
import { AdapterError } from '../errors.js';
import type { ShellAdapterConfig } from '../core/suite.js';
import type { Adapter, AdapterInput, AdapterStatus, InvokeContext, InvokeResult } from './types.js';

/**
 * Invokes any CLI-invocable agent. The prompt is delivered either on stdin or as
 * an argv token; `{{prompt}}` and `{{files}}` templates in `args` are
 * substituted. The process runs with the sandbox as its working directory and
 * its stdout is captured as the agent's output.
 *
 * Failures to *spawn* the process (e.g. command not found) are infra errors and
 * throw {@link AdapterError} (retryable). A process that runs and exits with any
 * code — or is killed by the timeout — is a real, recordable result and resolves
 * normally.
 *
 * Execution model: the process runs with the per-invocation sandbox as its
 * working directory (so file-writing agents and the `file_exists` matcher line
 * up). Because the CWD is the sandbox, a path-like `command` (containing a
 * separator, e.g. `./agent.sh`) is resolved against the 7runs invocation
 * directory before spawning; a bare command (`node`, `python`) is looked up on
 * PATH as usual. Two env vars are exported to the agent so it can locate its own
 * resources regardless of CWD:
 *   - `SEVENRUNS_SANDBOX` — the sandbox directory
 *   - `SEVENRUNS_CWD`     — the 7runs invocation directory
 */
export class ShellAdapter implements Adapter {
  public readonly type = 'shell';

  constructor(private readonly config: ShellAdapterConfig) {}

  public async prepare(): Promise<void> {
    // Nothing to warm up; spawn failures surface per-invocation as AdapterError.
  }

  public async invoke(input: AdapterInput, ctx: InvokeContext): Promise<InvokeResult> {
    const filesJoined = input.files.join(' ');
    const substitute = (s: string): string =>
      s.replace(/\{\{\s*prompt\s*\}\}/g, input.prompt).replace(/\{\{\s*files\s*\}\}/g, filesJoined);

    const args = this.config.args.map(substitute);

    // If the prompt goes via argv but no {{prompt}} placeholder was provided,
    // append it as the final argument.
    if (this.config.prompt_via === 'argv' && !this.config.args.some((a) => /\{\{\s*prompt\s*\}\}/.test(a))) {
      args.push(input.prompt);
    }

    const invocationCwd = process.cwd();
    const options = {
      cwd: ctx.sandbox,
      timeout: ctx.timeoutMs,
      reject: false as const,
      env: {
        ...this.config.env,
        SEVENRUNS_SANDBOX: ctx.sandbox,
        SEVENRUNS_CWD: invocationCwd,
      },
      // Only pipe stdin when the prompt is delivered that way.
      ...(this.config.prompt_via === 'stdin' ? { input: input.prompt } : {}),
    };

    const command = resolveCommand(this.config.command, invocationCwd);
    const started = performance.now();
    const child = execa(command, args, { ...options, detached: Boolean(ctx.signal) && process.platform !== 'win32' });
    const stop = () => killTree(child.pid);
    ctx.signal?.addEventListener('abort', stop, { once: true });
    const result = await child.finally(() => ctx.signal?.removeEventListener('abort', stop));
    const durationMs = Math.round(performance.now() - started);

    // Spawn-level failure (ENOENT/EACCES/…): the process never started. This is
    // an infrastructure error — retryable, not a measurement of the agent.
    if (!result.timedOut && result.exitCode === undefined && result.failed) {
      const code = (result as { code?: string }).code ?? 'spawn error';
      throw new AdapterError(
        `failed to spawn '${this.config.command}' (${code}): ${result.shortMessage ?? result.message}`,
      );
    }

    const output = typeof result.stdout === 'string' ? result.stdout : '';
    const exitCode = result.exitCode ?? null;
    const timedOut = Boolean(result.timedOut);
    const stderr = typeof result.stderr === 'string' ? result.stderr : '';
    const status: AdapterStatus = timedOut
      ? 'timeout'
      : exitCode === 0
        ? 'ok'
        : 'agent_error';

    return {
      output,
      status,
      ...(status === 'ok'
        ? {}
        : {
            error: {
              message: timedOut
                ? `command timed out after ${ctx.timeoutMs}ms`
                : `command exited with code ${String(exitCode)}${stderr ? `: ${stderr.slice(0, 500)}` : ''}`,
              error_code: timedOut ? 'timeout' : `exit_${String(exitCode)}`,
            },
          }),
      exitCode,
      timedOut,
      durationMs,
      // The shell adapter cannot know token usage.
      raw: {
        command,
        args,
        exitCode,
        timedOut,
        stderr,
      },
    };
  }
}

/**
 * Resolve a path-like command against the invocation directory. Bare commands
 * (no path separator) are returned unchanged for PATH lookup.
 */
function resolveCommand(command: string, invocationCwd: string): string {
  if (path.isAbsolute(command)) {
    return command;
  }
  if (command.includes('/') || command.includes(path.sep)) {
    return path.resolve(invocationCwd, command);
  }
  return command;
}
