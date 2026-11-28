import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandAdapter } from '../src/adapters/command.js';
import type { AdapterInput, InvokeContext } from '../src/adapters/types.js';
import type { CommandAdapterConfig } from '../src/core/suite.js';
import { SuiteValidationError } from '../src/errors.js';

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), '7runs-command-'));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function config(overrides: Partial<CommandAdapterConfig>): CommandAdapterConfig {
  return {
    type: 'command',
    command: [process.execPath],
    env_passthrough: [],
    input_format: 'text',
    output_format: 'text',
    response_path: 'output',
    usage_path: 'usage',
    max_output_bytes: 1_048_576,
    ...overrides,
  };
}

const input = (prompt = 'hello'): AdapterInput => ({
  prompt,
  files: [],
  caseId: 'case-1',
  runIndex: 3,
});
const context = (timeoutMs = 5_000): InvokeContext => ({ sandbox, timeoutMs });

describe('CommandAdapter', () => {
  it('sends text on stdin and captures stdout', async () => {
    const adapter = new CommandAdapter(
      config({ command: [process.execPath, fixture('stdin-echo.mjs')] }),
    );
    await adapter.prepare();
    const result = await adapter.invoke(input('hello agent'), context());
    expect(result).toMatchObject({ status: 'ok', output: 'reply: hello agent', exitCode: 0 });
  });

  it('supports a JSON request/response envelope including token usage', async () => {
    const script = [
      'let d="";',
      'process.stdin.on("data",c=>d+=c);',
      'process.stdin.on("end",()=>{',
      'const r=JSON.parse(d);',
      'process.stdout.write(JSON.stringify({data:{answer:r.input+":"+r.case_id+":"+r.run_index},usage:{prompt_tokens:12,completion_tokens:4,model:"model-x"}}));',
      '});',
    ].join('');
    const adapter = new CommandAdapter(
      config({
        command: [process.execPath, '-e', script],
        input_format: 'json',
        output_format: 'json',
        response_path: 'data.answer',
      }),
    );
    await adapter.prepare();
    const result = await adapter.invoke(input('question'), context());
    expect(result.output).toBe('question:case-1:3');
    expect(result.usage).toEqual({ input_tokens: 12, output_tokens: 4, model: 'model-x' });
  });

  it('uses an allowlist-only environment', async () => {
    process.env.ALLOWED_VAR = 'yes';
    process.env.SECRET_VAR = 'must-not-leak';
    try {
      const adapter = new CommandAdapter(
        config({
          command: [process.execPath, fixture('env-print.mjs')],
          env_passthrough: ['ALLOWED_VAR'],
        }),
      );
      await adapter.prepare();
      const result = await adapter.invoke(input(), context());
      expect(JSON.parse(result.output)).toEqual({
        allowed: 'yes',
        secret: 'unset',
        sandbox,
      });
    } finally {
      delete process.env.ALLOWED_VAR;
      delete process.env.SECRET_VAR;
    }
  });

  it('records a non-zero exit as agent_error without retry semantics', async () => {
    const adapter = new CommandAdapter(
      config({ command: [process.execPath, fixture('exit-nonzero.mjs')] }),
    );
    await adapter.prepare();
    const result = await adapter.invoke(input(), context());
    expect(result.status).toBe('agent_error');
    expect(result.exitCode).toBe(3);
    expect(result.error?.error_code).toBe('exit_3');
    expect(result.error?.message).toContain('boom');
  });

  it('fails fast when an explicitly named environment variable is missing', async () => {
    delete process.env.SEVENRUNS_TEST_MISSING;
    const adapter = new CommandAdapter(
      config({ env_passthrough: ['SEVENRUNS_TEST_MISSING'] }),
    );
    await expect(adapter.prepare()).rejects.toBeInstanceOf(SuiteValidationError);
  });

  it('fails in prepare when a bare executable is missing from PATH', async () => {
    const adapter = new CommandAdapter(
      config({
        command: ['sevenruns-command-that-does-not-exist'],
        env_passthrough: ['PATH'],
      }),
    );
    await expect(adapter.prepare()).rejects.toBeInstanceOf(SuiteValidationError);
  });

  it('caps stdout and records oversized output as an agent error', async () => {
    const adapter = new CommandAdapter(
      config({
        command: [process.execPath, '-e', 'process.stdout.write("x".repeat(2000))'],
        max_output_bytes: 100,
      }),
    );
    await adapter.prepare();
    const result = await adapter.invoke(input(), context());
    expect(result.status).toBe('agent_error');
    expect(result.error?.error_code).toBe('output_too_large');
    expect(Buffer.byteLength(result.output)).toBe(100);
  });

  it('kills the complete process tree on timeout', async () => {
    const sentinel = path.join(sandbox, 'grandchild-sentinel.txt');
    process.env.SENTINEL_FILE = sentinel;
    try {
      const adapter = new CommandAdapter(
        config({
          command: [process.execPath, fixture('tree-timeout.mjs')],
          env_passthrough: ['SENTINEL_FILE'],
        }),
      );
      await adapter.prepare();
      const result = await adapter.invoke(input(), context(250));
      expect(result.status).toBe('timeout');
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      delete process.env.SENTINEL_FILE;
    }
  });
});
