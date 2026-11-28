import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { HttpAdapterConfig } from '../core/suite.js';
import { SuiteValidationError } from '../errors.js';
import { describeShape, extractTokenUsage, getByPath } from './payload.js';
import type { Adapter, AdapterInput, AdapterStatus, InvokeContext, InvokeResult } from './types.js';

interface HttpFile {
  name: string;
  content_base64: string;
}

class ResponseLimitError extends Error {}

/** Generic bridge for invoking any agent exposed as an HTTP endpoint. */
export class HttpAdapter implements Adapter {
  public readonly type = 'http';
  private resolvedHeaders: Record<string, string> = {};

  constructor(private readonly config: HttpAdapterConfig) {}

  public async prepare(): Promise<void> {
    this.resolvedHeaders = {};
    for (const [name, value] of Object.entries(this.config.headers ?? {})) {
      this.resolvedHeaders[name] = resolveEnvRefs(value, name);
    }
  }

  public async invoke(input: AdapterInput, ctx: InvokeContext): Promise<InvokeResult> {
    const files = readInputFiles(input.files, ctx.sandbox);
    const body = JSON.stringify({
      input: input.prompt,
      files,
      case_id: input.caseId ?? null,
      run_index: input.runIndex ?? null,
    });
    const requestBytes = Buffer.byteLength(body);
    if (requestBytes > this.config.max_request_bytes) {
      throw new SuiteValidationError(
        `http adapter: request is ${requestBytes} bytes, above max_request_bytes ${this.config.max_request_bytes}`,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    const started = performance.now();

    try {
      const response = await fetch(this.config.url, {
        method: this.config.method,
        headers: { 'content-type': 'application/json', ...this.resolvedHeaders },
        body,
        signal: ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal,
      });
      const text = await readLimitedText(response, this.config.max_response_bytes);
      const durationMs = Math.round(performance.now() - started);

      if (!response.ok) {
        // A returned HTTP response is the agent endpoint's own outcome.
        // Every 4xx/5xx counts as a scored agent error unless the
        // suite explicitly opts that exact status into retry_statuses.
        const status: AdapterStatus = this.config.retry_statuses.includes(response.status)
          ? 'infra_error'
          : 'agent_error';
        return {
          output: '',
          status,
          error: {
            message: `endpoint returned HTTP ${response.status}${text ? `: ${text.slice(0, 500)}` : ''}`,
            error_code: `http_${response.status}`,
          },
          durationMs,
          raw: { httpStatus: response.status, body: text.slice(0, 2_000) },
        };
      }

      if (this.config.response_format === 'text') {
        return {
          output: text,
          status: 'ok',
          durationMs,
          raw: { httpStatus: response.status, response: text },
        };
      }

      const payload = parseJson(text, response.status, this.config.response_path);
      const output = getByPath(payload, this.config.response_path);
      if (typeof output !== 'string') {
        throw new SuiteValidationError(
          `http adapter: response_path '${this.config.response_path}' must resolve to a string; response shape: ${describeShape(payload)}`,
        );
      }
      const usage = extractTokenUsage(
        payload,
        this.config.usage_path,
        this.config.model_path,
        'http adapter',
      );
      const trace =
        this.config.trace_path === undefined
          ? undefined
          : getByPath(payload, this.config.trace_path);
      return {
        output,
        status: 'ok',
        durationMs,
        ...(usage !== undefined ? { usage } : {}),
        ...(trace !== undefined ? { trace } : {}),
        raw: { httpStatus: response.status, response: payload },
      };
    } catch (error) {
      const durationMs = Math.round(performance.now() - started);
      if (controller.signal.aborted) {
        return {
          output: '',
          status: 'timeout',
          error: {
            message: `HTTP request timed out after ${ctx.timeoutMs}ms`,
            error_code: 'timeout',
          },
          timedOut: true,
          durationMs,
          raw: { method: this.config.method },
        };
      }
      if (error instanceof ResponseLimitError) {
        return {
          output: '',
          status: 'agent_error',
          error: {
            message: error.message,
            error_code: 'response_too_large',
          },
          durationMs,
          raw: { method: this.config.method },
        };
      }
      if (error instanceof SuiteValidationError) throw error;
      return {
        output: '',
        status: 'infra_error',
        error: {
          message: `transport error calling endpoint: ${(error as Error).message}`,
          error_code: (error as NodeJS.ErrnoException).code ?? 'transport_error',
        },
        durationMs,
        raw: { method: this.config.method },
      };
    } finally {
      // The timeout covers headers AND the complete response body.
      clearTimeout(timer);
    }
  }
}

function readInputFiles(names: readonly string[], sandbox: string): HttpFile[] {
  return names.map((name) => {
    try {
      return {
        name,
        content_base64: readFileSync(path.join(sandbox, name)).toString('base64'),
      };
    } catch (error) {
      throw new SuiteValidationError(
        `http adapter: cannot read input file '${name}' from the invocation sandbox: ${(error as Error).message}`,
      );
    }
  });
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // The connection may already be closing; the size violation remains authoritative.
      }
      throw new ResponseLimitError(`HTTP response exceeded ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function parseJson(text: string, status: number, responsePath: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new SuiteValidationError(
      `http adapter: endpoint returned non-JSON on HTTP ${status}; cannot read response_path '${responsePath}'. First 200 chars: ${text.slice(0, 200)}`,
    );
  }
}

function resolveEnvRefs(value: string, headerName: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const env = process.env[name];
    if (env === undefined) {
      throw new SuiteValidationError(
        `http adapter: header '${headerName}' references environment variable '${name}', which is not set`,
      );
    }
    return env;
  });
}
