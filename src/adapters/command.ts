import { accessSync, constants, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CommandAdapterConfig } from '../core/suite.js';
import { SuiteValidationError } from '../errors.js';
import { describeShape, extractTokenUsage, getByPath } from './payload.js';
import type { Adapter, AdapterInput, AdapterStatus, InvokeContext, InvokeResult } from './types.js';

/** Shell-free bridge for local CLIs and SDK wrapper scripts. */
export class CommandAdapter implements Adapter {
  public readonly type = 'command';
  private preparedCwd: string | undefined;
  private preparedExecutable: string | undefined;

  constructor(private readonly config: CommandAdapterConfig) {}

  public async prepare(): Promise<void> {
    for (const name of this.config.env_passthrough) {
      if (process.env[name] === undefined) {
        throw new SuiteValidationError(
          `command adapter: env_passthrough references '${name}', but it is not set`,
        );
      }
    }

    if (this.config.cwd !== undefined) {
      this.preparedCwd = path.resolve(process.cwd(), this.config.cwd);
      try {
        if (!statSync(this.preparedCwd).isDirectory()) throw new Error('not a directory');
      } catch (error) {
        throw new SuiteValidationError(
          `command adapter: cwd '${this.config.cwd}' is not a readable directory: ${(error as Error).message}`,
        );
      }
    }

    const executable = this.config.command[0] as string;
    if (path.isAbsolute(executable) || (this.preparedCwd !== undefined && isPathLike(executable))) {
      this.preparedExecutable = path.isAbsolute(executable)
        ? executable
        : path.resolve(this.preparedCwd as string, executable);
      validateExecutable(this.preparedExecutable);
    } else if (!isPathLike(executable)) {
      if (!this.config.env_passthrough.includes('PATH')) {
        throw new SuiteValidationError(
          `command adapter: bare executable '${executable}' requires PATH in env_passthrough`,
        );
      }
      this.preparedExecutable = findOnPath(executable, process.env.PATH as string);
    }
  }

  public async invoke(input: AdapterInput, ctx: InvokeContext): Promise<InvokeResult> {
    const [configuredFile, ...args] = this.config.command;
    const cwd = this.preparedCwd ?? ctx.sandbox;
    const file =
      this.preparedExecutable ??
      (isPathLike(configuredFile as string)
        ? path.resolve(cwd, configuredFile as string)
        : (configuredFile as string));
    if (this.preparedExecutable === undefined && isPathLike(configuredFile as string)) {
      validateExecutable(file);
    }

    const env: Record<string, string> = {
      SEVENRUNS_SANDBOX: ctx.sandbox,
      SEVENRUNS_CWD: process.cwd(),
    };
    for (const name of this.config.env_passthrough) {
      env[name] = process.env[name] as string;
    }
    if (process.platform === 'win32' && process.env.SystemRoot !== undefined) {
      env.SystemRoot = process.env.SystemRoot;
    }

    const request =
      this.config.input_format === 'json'
        ? JSON.stringify({
            input: input.prompt,
            files: input.files,
            case_id: input.caseId ?? null,
            run_index: input.runIndex ?? null,
          })
        : input.prompt;

    const started = performance.now();
    return await new Promise<InvokeResult>((resolve, reject) => {
      const child = spawn(file, args, {
        cwd,
        env,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let termination: 'timeout' | 'output_limit' | null = null;
      let settled = false;

      const timer = setTimeout(() => {
        if (termination === null) termination = 'timeout';
        killTree(child.pid);
      }, ctx.timeoutMs);

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const finish = (result: InvokeResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBytes >= this.config.max_output_bytes) {
          if (termination === null) {
            termination = 'output_limit';
            killTree(child.pid);
          }
          return;
        }
        const remaining = this.config.max_output_bytes - stdoutBytes;
        const kept = chunk.subarray(0, remaining);
        stdout.push(kept);
        stdoutBytes += kept.length;
        if (kept.length < chunk.length && termination === null) {
          termination = 'output_limit';
          killTree(child.pid);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes >= this.config.max_output_bytes) return;
        const kept = chunk.subarray(0, this.config.max_output_bytes - stderrBytes);
        stderr.push(kept);
        stderrBytes += kept.length;
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'EACCES') {
          fail(
            new SuiteValidationError(
              `command adapter: cannot execute '${String(configuredFile)}' (${error.code})`,
            ),
          );
          return;
        }
        finish({
          output: '',
          status: 'infra_error',
          error: {
            message: `failed to spawn '${String(configuredFile)}': ${error.message}`,
            error_code: error.code ?? 'spawn_error',
          },
          durationMs: Math.round(performance.now() - started),
          raw: { command: this.config.command, cwd, spawnError: error.message },
        });
      });
      child.on('close', (code, signal) => {
        const durationMs = Math.round(performance.now() - started);
        const stdoutText = stripFinalNewline(Buffer.concat(stdout).toString('utf8'));
        const stderrText = Buffer.concat(stderr).toString('utf8');
        const status: AdapterStatus =
          termination === 'timeout'
            ? 'timeout'
            : termination === 'output_limit' || code !== 0
              ? 'agent_error'
              : 'ok';

        if (status !== 'ok') {
          const error =
            termination === 'timeout'
              ? {
                  message: `command timed out after ${ctx.timeoutMs}ms (process tree killed)`,
                  error_code: 'timeout',
                }
              : termination === 'output_limit'
                ? {
                    message: `command output exceeded ${this.config.max_output_bytes} bytes`,
                    error_code: 'output_too_large',
                  }
                : {
                    message: `command exited with ${code === null ? `signal ${String(signal)}` : `code ${String(code)}`}${stderrText ? `: ${stderrText.slice(0, 500)}` : ''}`,
                    error_code: code === null ? `signal_${String(signal)}` : `exit_${String(code)}`,
                  };
          finish({
            output: stdoutText,
            status,
            error,
            exitCode: code,
            timedOut: termination === 'timeout',
            durationMs,
            raw: { command: this.config.command, cwd, signal, stderr: stderrText },
          });
          return;
        }

        try {
          const normalized = this.normalizeSuccess(stdoutText);
          finish({
            ...normalized,
            status: 'ok',
            exitCode: code,
            timedOut: false,
            durationMs,
            raw: {
              command: this.config.command,
              cwd,
              signal,
              stderr: stderrText,
              response: normalized.raw,
            },
          });
        } catch (error) {
          fail(error as Error);
        }
      });

      child.stdin.on('error', () => undefined);
      child.stdin.end(request);
    });
  }

  private normalizeSuccess(stdout: string): Pick<InvokeResult, 'output' | 'usage' | 'trace' | 'raw'> {
    if (this.config.output_format === 'text') return { output: stdout, raw: stdout };

    let payload: unknown;
    try {
      payload = JSON.parse(stdout);
    } catch {
      throw new SuiteValidationError(
        `command adapter: output_format is json but stdout is not valid JSON. First 200 chars: ${stdout.slice(0, 200)}`,
      );
    }
    const output = getByPath(payload, this.config.response_path);
    if (typeof output !== 'string') {
      throw new SuiteValidationError(
        `command adapter: response_path '${this.config.response_path}' must resolve to a string; response shape: ${describeShape(payload)}`,
      );
    }
    const usage = extractTokenUsage(payload, this.config.usage_path, undefined, 'command adapter');
    const trace =
      this.config.trace_path === undefined ? undefined : getByPath(payload, this.config.trace_path);
    return {
      output,
      ...(usage !== undefined ? { usage } : {}),
      ...(trace !== undefined ? { trace } : {}),
      raw: payload,
    };
  }
}

function validateExecutable(file: string): void {
  try {
    accessSync(file, constants.X_OK);
  } catch (error) {
    throw new SuiteValidationError(
      `command adapter: cannot execute '${file}': ${(error as Error).message}`,
    );
  }
}

function isPathLike(file: string): boolean {
  return path.isAbsolute(file) || file.includes('/') || file.includes('\\');
}

function findOnPath(executable: string, pathValue: string): string {
  const extensions =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
      : [''];
  for (const directory of pathValue.split(path.delimiter)) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${executable}${extension}`);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Continue searching the configured PATH.
      }
    }
  }
  throw new SuiteValidationError(
    `command adapter: executable '${executable}' was not found on the passed-through PATH`,
  );
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // The process may already have exited.
  }
}

function stripFinalNewline(value: string): string {
  return value.replace(/\r?\n$/, '');
}
