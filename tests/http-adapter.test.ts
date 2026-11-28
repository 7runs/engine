import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpAdapter } from '../src/adapters/http.js';
import type { AdapterInput, InvokeContext } from '../src/adapters/types.js';
import type { HttpAdapterConfig } from '../src/core/suite.js';
import { invokeWithRetry } from '../src/core/runner.js';
import { runSuite } from '../src/core/runner.js';
import { parseSuite } from '../src/core/suite.js';
import { Store } from '../src/core/store.js';
import { AdapterError, SuiteValidationError } from '../src/errors.js';
import { buildReport } from '../src/report/json.js';

interface HandlerResult {
  status?: number;
  json?: unknown;
  text?: string;
}

type Handler = (body: unknown, headers: IncomingHttpHeaders) => HandlerResult;

const servers: Server[] = [];
let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), '7runs-http-'));
});
afterEach(async () => {
  rmSync(sandbox, { recursive: true, force: true });
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function startServer(handler: Handler): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body: unknown = raw === '' ? undefined : JSON.parse(raw);
      const result = handler(body, request.headers);
      response.statusCode = result.status ?? 200;
      if (result.text !== undefined) {
        response.end(result.text);
      } else {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(result.json ?? {}));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('missing server address');
  return `http://127.0.0.1:${address.port}/agent`;
}

function config(overrides: Partial<HttpAdapterConfig> & { url: string }): HttpAdapterConfig {
  return {
    type: 'http',
    method: 'POST',
    response_format: 'json',
    response_path: 'output',
    usage_path: 'usage',
    model_path: 'model',
    retry_statuses: [],
    max_response_bytes: 1_048_576,
    max_request_bytes: 10_485_760,
    ...overrides,
  };
}

const input = (overrides: Partial<AdapterInput> = {}): AdapterInput => ({
  prompt: 'the question',
  files: [],
  caseId: 'case-1',
  runIndex: 3,
  ...overrides,
});
const context = (timeoutMs = 5_000): InvokeContext => ({ sandbox, timeoutMs });

describe('HttpAdapter', () => {
  it('sends prompt, correlation fields, and actual file contents', async () => {
    writeFileSync(path.join(sandbox, 'policy.txt'), 'refund within 14 days');
    let received: unknown;
    const url = await startServer((body) => {
      received = body;
      return { json: { output: 'approved' } };
    });
    const adapter = new HttpAdapter(config({ url }));
    await adapter.prepare();
    const result = await adapter.invoke(input({ files: ['policy.txt'] }), context());
    expect(result).toMatchObject({ status: 'ok', output: 'approved' });
    expect(received).toEqual({
      input: 'the question',
      files: [
        {
          name: 'policy.txt',
          content_base64: Buffer.from('refund within 14 days').toString('base64'),
        },
      ],
      case_id: 'case-1',
      run_index: 3,
    });
  });

  it('maps nested output and normalizes provider token usage', async () => {
    const url = await startServer(() => ({
      json: {
        data: { answer: 'forty two' },
        usage: { prompt_tokens: 20, completion_tokens: 5 },
        model: 'provider-model',
      },
    }));
    const adapter = new HttpAdapter(config({ url, response_path: 'data.answer' }));
    await adapter.prepare();
    const result = await adapter.invoke(input(), context());
    expect(result.output).toBe('forty two');
    expect(result.usage).toEqual({
      input_tokens: 20,
      output_tokens: 5,
      model: 'provider-model',
    });
  });

  it('resolves secret headers from the environment without storing them in config', async () => {
    const token = randomUUID();
    process.env.SEVENRUNS_HTTP_TOKEN = token;
    try {
      let authorization: string | undefined;
      const url = await startServer((_body, headers) => {
        authorization = headers.authorization;
        return { json: { output: 'ok' } };
      });
      const settings = config({ url, headers: { Authorization: 'Bearer ${SEVENRUNS_HTTP_TOKEN}' } });
      const adapter = new HttpAdapter(settings);
      await adapter.prepare();
      await adapter.invoke(input(), context());
      expect(authorization).toBe(`Bearer ${token}`);
      expect(JSON.stringify(settings)).not.toContain(token);
    } finally {
      delete process.env.SEVENRUNS_HTTP_TOKEN;
    }
  });

  it('fails fast when a referenced secret is missing', async () => {
    delete process.env.SEVENRUNS_HTTP_MISSING;
    const adapter = new HttpAdapter(
      config({
        url: 'https://example.invalid/agent',
        headers: { Authorization: 'Bearer ${SEVENRUNS_HTTP_MISSING}' },
      }),
    );
    await expect(adapter.prepare()).rejects.toBeInstanceOf(SuiteValidationError);
  });

  it('does not retry a returned HTTP 5xx by default', async () => {
    let calls = 0;
    const url = await startServer(() => {
      calls++;
      return { status: 500, json: { error: 'agent bug' } };
    });
    const adapter = new HttpAdapter(config({ url }));
    await adapter.prepare();
    const result = await invokeWithRetry(adapter, input(), sandbox, 5_000, 2, async () => undefined);
    expect(result.result.status).toBe('agent_error');
    expect(result.result.error?.error_code).toBe('http_500');
    expect(result.infraRetries).toBe(0);
    expect(calls).toBe(1);
  });

  it('retries only an explicitly configured HTTP status and records retry count', async () => {
    let calls = 0;
    const url = await startServer(() => {
      calls++;
      return calls < 3
        ? { status: 503, json: { error: 'busy' } }
        : { json: { output: 'recovered' } };
    });
    const adapter = new HttpAdapter(config({ url, retry_statuses: [503] }));
    await adapter.prepare();
    const result = await invokeWithRetry(adapter, input(), sandbox, 5_000, 2, async () => undefined);
    expect(result.result).toMatchObject({ status: 'ok', output: 'recovered' });
    expect(result.infraRetries).toBe(2);
    expect(calls).toBe(3);
  });

  it('aborts after bounded retries when an opted-in status persists', async () => {
    let calls = 0;
    const url = await startServer(() => {
      calls++;
      return { status: 503, json: { error: 'still busy' } };
    });
    const adapter = new HttpAdapter(config({ url, retry_statuses: [503] }));
    await adapter.prepare();
    await expect(
      invokeWithRetry(adapter, input(), sandbox, 5_000, 2, async () => undefined),
    ).rejects.toBeInstanceOf(AdapterError);
    expect(calls).toBe(3);
  });

  it('classifies a transport failure as retryable infrastructure', async () => {
    const adapter = new HttpAdapter(config({ url: 'http://127.0.0.1:1/agent' }));
    await adapter.prepare();
    const first = await adapter.invoke(input(), context());
    expect(first.status).toBe('infra_error');
    expect(first.error?.error_code).toBeDefined();
    await expect(
      invokeWithRetry(adapter, input(), sandbox, 1_000, 2, async () => undefined),
    ).rejects.toBeInstanceOf(AdapterError);
  });

  it('does not retry HTTP 4xx agent errors', async () => {
    let calls = 0;
    const url = await startServer(() => {
      calls++;
      return { status: 400, json: { error: 'bad input' } };
    });
    const adapter = new HttpAdapter(config({ url }));
    await adapter.prepare();
    const result = await invokeWithRetry(adapter, input(), sandbox, 5_000, 2, async () => undefined);
    expect(result.result.status).toBe('agent_error');
    expect(result.infraRetries).toBe(0);
    expect(calls).toBe(1);
  });

  it('keeps the timeout active while reading a delayed response body', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.flushHeaders();
      setTimeout(() => response.end(JSON.stringify({ output: 'too late' })), 400);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('missing server address');
    const adapter = new HttpAdapter(
      config({ url: `http://127.0.0.1:${address.port}/agent` }),
    );
    await adapter.prepare();
    const result = await adapter.invoke(input(), context(80));
    expect(result.status).toBe('timeout');
    expect(result.durationMs).toBeGreaterThanOrEqual(60);
    expect(result.durationMs).toBeLessThan(300);
  });

  it('caps oversized responses', async () => {
    const url = await startServer(() => ({ json: { output: 'x'.repeat(2_000) } }));
    const adapter = new HttpAdapter(config({ url, max_response_bytes: 100 }));
    await adapter.prepare();
    const result = await adapter.invoke(input(), context());
    expect(result.status).toBe('agent_error');
    expect(result.error?.error_code).toBe('response_too_large');
  });

  it('fails fast before transport when the serialized request exceeds its cap', async () => {
    const adapter = new HttpAdapter(
      config({ url: 'https://example.invalid/agent', max_request_bytes: 32 }),
    );
    await adapter.prepare();
    await expect(adapter.invoke(input({ prompt: 'x'.repeat(100) }), context())).rejects.toThrow(
      /above max_request_bytes/,
    );
  });

  it('fails fast when response mapping is wrong', async () => {
    const url = await startServer(() => ({ json: { unexpected: 'shape' } }));
    const adapter = new HttpAdapter(config({ url }));
    await adapter.prepare();
    await expect(adapter.invoke(input(), context())).rejects.toBeInstanceOf(SuiteValidationError);
  });

  it('supports plain-text endpoints when configured', async () => {
    const url = await startServer(() => ({ text: 'plain answer' }));
    const adapter = new HttpAdapter(config({ url, response_format: 'text' }));
    await adapter.prepare();
    const result = await adapter.invoke(input(), context());
    expect(result).toMatchObject({ status: 'ok', output: 'plain answer' });
    expect(result.usage).toBeUndefined();
  });

  it('runs end-to-end through storage and reports provider usage', async () => {
    const url = await startServer(() => ({
      json: {
        output: 'ELIGIBLE',
        usage: { input_tokens: 100, output_tokens: 10, model: 'agent-model' },
      },
    }));
    const suite = parseSuite({
      name: 'http-e2e',
      adapter: { type: 'http', url },
      cases: [
        { id: 'refund', input: { prompt: 'question' }, checks: [{ equals: 'ELIGIBLE' }] },
      ],
    });
    const store = new Store(path.join(sandbox, 'store'));
    const { meta, results } = await runSuite(
      suite,
      sandbox,
      new HttpAdapter(suite.adapter.type === 'http' ? suite.adapter : config({ url })),
      store,
      { reps: 2, runId: 'http-e2e-run' },
    );
    const report = buildReport(meta, results, {
      'agent-model': { input_per_mtok: 2, output_per_mtok: 10 },
    });
    expect(results.every((result) => result.status === 'ok' && result.passed)).toBe(true);
    expect(results.map((result) => result.usage)).toEqual([
      { input_tokens: 100, output_tokens: 10, model: 'agent-model' },
      { input_tokens: 100, output_tokens: 10, model: 'agent-model' },
    ]);
    expect(report.metrics.cost).toMatchObject({ known: 2, unknown: 0 });
    expect(report.metrics.cost?.totalUsd).toBeCloseTo(0.0006, 10);
    expect(report.metrics.cost?.meanUsd).toBeCloseTo(0.0003, 10);
  });
});
