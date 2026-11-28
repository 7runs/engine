import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShellAdapter } from '../src/adapters/shell.js';
import type { ShellAdapterConfig } from '../src/core/suite.js';
import type { AdapterInput } from '../src/adapters/types.js';
import { AdapterError } from '../src/errors.js';

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), '7runs-sh-'));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function cfg(over: Partial<ShellAdapterConfig>): ShellAdapterConfig {
  return { type: 'shell', command: 'node', args: [], prompt_via: 'stdin', ...over };
}

function invoke(config: ShellAdapterConfig, input: Partial<AdapterInput> = {}, timeoutMs = 10_000) {
  const adapter = new ShellAdapter(config);
  return adapter.invoke({ prompt: input.prompt ?? '', files: input.files ?? [] }, { sandbox, timeoutMs });
}

describe('ShellAdapter', () => {
  it('delivers the prompt on stdin and captures stdout', async () => {
    const c = cfg({
      args: ['-e', 'let d="";process.stdin.on("data",x=>d+=x);process.stdin.on("end",()=>process.stdout.write("got:"+d))'],
      prompt_via: 'stdin',
    });
    const r = await invoke(c, { prompt: 'PROMPT' });
    expect(r.output).toBe('got:PROMPT');
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
  });

  it('appends the prompt as an argv token when prompt_via=argv and no placeholder', async () => {
    const c = cfg({
      args: ['-e', 'process.stdout.write("arg:"+process.argv[process.argv.length-1])'],
      prompt_via: 'argv',
    });
    const r = await invoke(c, { prompt: 'HELLO' });
    expect(r.output).toBe('arg:HELLO');
  });

  it('substitutes the {{prompt}} template in args', async () => {
    const c = cfg({
      args: ['-e', 'process.stdout.write("t:"+process.argv[1])', '{{prompt}}'],
      prompt_via: 'argv',
    });
    const r = await invoke(c, { prompt: 'XYZ' });
    expect(r.output).toBe('t:XYZ');
  });

  it('captures non-zero exit codes as a real result (no throw, no retry)', async () => {
    const c = cfg({ args: ['-e', 'process.stdout.write("partial");process.exit(2)'] });
    const r = await invoke(c);
    expect(r.exitCode).toBe(2);
    expect(r.output).toBe('partial');
    expect(r.timedOut).toBe(false);
  });

  it('reports a timeout without throwing', async () => {
    const c = cfg({ args: ['-e', 'setTimeout(()=>{},5000)'] });
    const r = await invoke(c, {}, 200);
    expect(r.timedOut).toBe(true);
  });

  it('exposes SEVENRUNS_SANDBOX to the agent', async () => {
    const c = cfg({ args: ['-e', 'process.stdout.write(process.env.SEVENRUNS_SANDBOX||"none")'] });
    const r = await invoke(c);
    expect(r.output).toBe(sandbox);
  });

  it('throws AdapterError when the command cannot be spawned', async () => {
    const c = cfg({ command: 'this-binary-does-not-exist-7runs-xyz', args: [] });
    await expect(invoke(c)).rejects.toBeInstanceOf(AdapterError);
  });
});
