import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invokeWithRetry, runSuite } from '../src/core/runner.js';
import { parseSuite } from '../src/core/suite.js';
import type { Suite } from '../src/core/suite.js';
import { Store } from '../src/core/store.js';
import type { ExecutionResult } from '../src/core/store.js';
import { createAdapter } from '../src/adapters/index.js';
import type { Adapter, AdapterInput, InvokeContext, InvokeResult } from '../src/adapters/types.js';
import { AdapterError } from '../src/errors.js';

const counterAgent = fileURLToPath(new URL('./fixtures/counter-agent.mjs', import.meta.url));

const fixedNow = () => new Date('2026-07-17T00:00:00.000Z');

let storeRoot: string;
let store: Store;
beforeEach(() => {
  storeRoot = mkdtempSync(path.join(tmpdir(), '7runs-store-'));
  store = new Store(storeRoot);
});
afterEach(() => rmSync(storeRoot, { recursive: true, force: true }));

function suiteOf(raw: unknown): Suite {
  return parseSuite(raw);
}

// A tiny inline echo agent (case-independent) for deterministic multi-case runs.
const echoAgentArgs = [
  '-e',
  'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write("echo:"+d))',
];

describe('runSuite — deterministic multi-case run', () => {
  it('runs every case × 5 reps and writes a complete, correct results.jsonl', async () => {
    const suite = suiteOf({
      name: 'multi',
      adapter: { type: 'shell', command: 'node', args: echoAgentArgs },
      cases: [
        { id: 'alpha', input: { prompt: 'alpha' }, checks: [{ equals: 'echo:alpha' }] },
        { id: 'beta', input: { prompt: 'beta' }, checks: [{ contains: 'echo:' }] },
      ],
    });
    const adapter = createAdapter(suite.adapter);
    const { meta, results, dir } = await runSuite(suite, storeRoot, adapter, store, {
      reps: 5,
      concurrency: 4,
      runId: 'run-multi',
      now: fixedNow,
    });

    // 2 cases × 5 reps = 10 executions.
    expect(results).toHaveLength(10);
    expect(meta.summary).toEqual({
      cases: 2,
      reps: 5,
      executions: 10,
      passExecutions: 10,
      failExecutions: 0,
    });

    // results.jsonl on disk: exactly 10 well-formed lines, all passed.
    const lines = readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(10);
    const parsed = lines.map((l) => JSON.parse(l) as ExecutionResult);
    expect(parsed.every((r) => r.passed)).toBe(true);
    for (const caseId of ['alpha', 'beta']) {
      const reps = parsed.filter((r) => r.caseId === caseId).map((r) => r.rep).sort();
      expect(reps).toEqual([0, 1, 2, 3, 4]);
    }

    // Every raw record persisted.
    for (const caseId of ['alpha', 'beta']) {
      for (let rep = 0; rep < 5; rep++) {
        expect(existsSync(path.join(dir, 'raw', caseId, `${rep}.json`))).toBe(true);
      }
    }
  });
});

describe('runSuite — flaky agent (fails on the 3rd rep)', () => {
  it('records the mixed per-rep outcomes without retrying the wrong answer', async () => {
    const counterFile = path.join(storeRoot, 'counter.txt');
    const suite = suiteOf({
      name: 'flaky',
      adapter: { type: 'shell', command: 'node', args: [counterAgent], env: { COUNTER_FILE: counterFile } },
      cases: [{ id: 'c', input: { prompt: 'go' }, checks: [{ equals: 'PASS' }] }],
    });
    const adapter = createAdapter(suite.adapter);
    // concurrency=1 makes the shared counter deterministic: reps run 1..5 in order.
    const { results } = await runSuite(suite, storeRoot, adapter, store, {
      reps: 5,
      concurrency: 1,
      runId: 'run-flaky',
      now: fixedNow,
    });

    const byRep = [...results].sort((a, b) => a.rep - b.rep);
    expect(byRep.map((r) => r.passed)).toEqual([true, true, false, true, true]);
    // The wrong answer (rep 2) was NOT retried.
    expect(byRep[2]?.infraRetries).toBe(0);
    expect(byRep[2]?.checks[0]?.passed).toBe(false);
  });
});

describe('runSuite — filtering', () => {
  const suite = () =>
    suiteOf({
      name: 'filtered',
      adapter: { type: 'shell', command: 'node', args: echoAgentArgs },
      cases: [
        { id: 'a', tags: ['fast'], input: { prompt: 'a' }, checks: [{ contains: 'echo' }] },
        { id: 'b', tags: ['slow'], input: { prompt: 'b' }, checks: [{ contains: 'echo' }] },
      ],
    });

  it('filters by case id', async () => {
    const s = suite();
    const { meta } = await runSuite(s, storeRoot, createAdapter(s.adapter), store, {
      reps: 2,
      filter: 'a',
      runId: 'r1',
      now: fixedNow,
    });
    expect(meta.caseIds).toEqual(['a']);
    expect(meta.summary.executions).toBe(2);
  });

  it('filters by tag', async () => {
    const s = suite();
    const { meta } = await runSuite(s, storeRoot, createAdapter(s.adapter), store, {
      reps: 2,
      filter: 'slow',
      runId: 'r2',
      now: fixedNow,
    });
    expect(meta.caseIds).toEqual(['b']);
  });

  it('throws when no case matches the filter', async () => {
    const s = suite();
    await expect(
      runSuite(s, storeRoot, createAdapter(s.adapter), store, { filter: 'nope', now: fixedNow }),
    ).rejects.toThrow(/no cases matched/);
  });
});

describe('runSuite — config validation at run time', () => {
  it('throws SuiteValidationError for a missing input file', async () => {
    const suite = suiteOf({
      name: 'missing-file',
      adapter: { type: 'shell', command: 'node', args: echoAgentArgs },
      cases: [
        { id: 'c', input: { prompt: 'x', files: ['does-not-exist.txt'] }, checks: [{ contains: 'echo' }] },
      ],
    });
    await expect(
      runSuite(suite, storeRoot, createAdapter(suite.adapter), store, { reps: 1, now: fixedNow }),
    ).rejects.toThrow(/input file not found/);
  });

  it('rejects duplicate input basenames instead of silently overwriting a fixture', async () => {
    const first = path.join(storeRoot, 'a');
    const second = path.join(storeRoot, 'b');
    mkdirSync(first);
    mkdirSync(second);
    writeFileSync(path.join(first, 'policy.txt'), 'one');
    writeFileSync(path.join(second, 'policy.txt'), 'two');
    const suite = suiteOf({
      name: 'duplicate-files',
      adapter: { type: 'shell', command: 'node', args: echoAgentArgs },
      cases: [
        {
          id: 'c',
          input: { prompt: 'x', files: ['a/policy.txt', 'b/policy.txt'] },
          checks: [{ contains: 'echo' }],
        },
      ],
    });
    await expect(
      runSuite(suite, storeRoot, createAdapter(suite.adapter), store, { reps: 1, now: fixedNow }),
    ).rejects.toThrow(/unique basenames/);
  });
});

// A programmable fake adapter for exercising the infra-retry policy in isolation.
class FakeAdapter implements Adapter {
  public readonly type = 'fake';
  private calls = 0;
  constructor(private readonly plan: Array<'infra' | 'ok'>) {}
  async prepare(): Promise<void> {}
  async invoke(_input: AdapterInput, _ctx: InvokeContext): Promise<InvokeResult> {
    const step = this.plan[this.calls] ?? 'ok';
    this.calls++;
    if (step === 'infra') {
      throw new AdapterError('transient infra failure');
    }
    return { output: 'done', status: 'ok', exitCode: 0 };
  }
}

describe('invokeWithRetry — infra-only retry policy', () => {
  const input: AdapterInput = { prompt: 'p', files: [] };
  const noSleep = async () => {};

  it('retries infra errors then succeeds, counting the retries', async () => {
    const adapter = new FakeAdapter(['infra', 'infra', 'ok']);
    const { result, infraRetries } = await invokeWithRetry(adapter, input, '/sandbox', 1000, 2, noSleep);
    expect(result.output).toBe('done');
    expect(infraRetries).toBe(2);
  });

  it('gives up after MAX retries and rethrows AdapterError', async () => {
    const adapter = new FakeAdapter(['infra', 'infra', 'infra', 'infra']);
    await expect(invokeWithRetry(adapter, input, '/sandbox', 1000, 2, noSleep)).rejects.toBeInstanceOf(
      AdapterError,
    );
  });
});

class StatusAdapter implements Adapter {
  public readonly type = 'status';
  constructor(private readonly result: InvokeResult) {}
  async prepare(): Promise<void> {}
  async invoke(_input: AdapterInput, _ctx: InvokeContext): Promise<InvokeResult> {
    return this.result;
  }
}

describe('runSuite — normalized adapter outcomes', () => {
  const statusSuite = () =>
    suiteOf({
      name: 'status',
      adapter: { type: 'shell', command: 'node' },
      positive_when: { contains: 'POSITIVE' },
      cases: [
        {
          id: 'c',
          label: 'positive',
          input: { prompt: 'x' },
          checks: [{ contains: 'would-pass' }],
        },
      ],
    });

  it('records an agent error as a failed execution and does not run checks', async () => {
    const adapter = new StatusAdapter({
      output: 'would-pass POSITIVE',
      status: 'agent_error',
      error: { message: 'agent crashed', error_code: 'exit_1' },
      exitCode: 1,
      durationMs: 23,
    });
    const { results } = await runSuite(statusSuite(), storeRoot, adapter, store, {
      reps: 1,
      runId: 'status-error',
      now: fixedNow,
    });
    expect(results[0]).toMatchObject({
      passed: false,
      status: 'agent_error',
      positive: false,
      durationMs: 23,
      checks: [],
    });
  });

  it('records timeout as a failed execution', async () => {
    const adapter = new StatusAdapter({
      output: '',
      status: 'timeout',
      error: { message: 'too slow', error_code: 'timeout' },
      timedOut: true,
    });
    const { results } = await runSuite(statusSuite(), storeRoot, adapter, store, {
      reps: 1,
      runId: 'status-timeout',
      now: fixedNow,
    });
    expect(results[0]).toMatchObject({ passed: false, status: 'timeout', timedOut: true });
  });

  it('retries returned infra_error results, not only thrown AdapterError values', async () => {
    let calls = 0;
    const adapter: Adapter = {
      type: 'returned-infra',
      async prepare() {},
      async invoke() {
        calls++;
        return calls < 3
          ? {
              output: '',
              status: 'infra_error' as const,
              error: { message: 'network down', error_code: 'network' },
            }
          : { output: 'done', status: 'ok' as const };
      },
    };
    const result = await invokeWithRetry(adapter, { prompt: 'x', files: [] }, sandboxPath(), 100, 2, async () => undefined);
    expect(result.infraRetries).toBe(2);
    expect(calls).toBe(3);
  });
});

describe('runSuite — persistent infra error aborts the run (no partial record)', () => {
  it('does not write any run when infra keeps failing', async () => {
    const suite = suiteOf({
      name: 'infra-dead',
      adapter: { type: 'shell', command: 'node', args: echoAgentArgs },
      cases: [{ id: 'c', input: { prompt: 'x' }, checks: [{ contains: 'echo' }] }],
    });
    const alwaysInfra = new FakeAdapter(['infra', 'infra', 'infra', 'infra', 'infra', 'infra']);
    await expect(
      runSuite(suite, storeRoot, alwaysInfra, store, { reps: 3, concurrency: 1, now: fixedNow }),
    ).rejects.toBeInstanceOf(AdapterError);
    // A failed run must not leave a partial record.
    expect(store.listRuns()).toHaveLength(0);
  });
});

function sandboxPath(): string {
  return storeRoot;
}
