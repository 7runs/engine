import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/core/store.js';
import type { ExecutionResult, RawRecord, RunMeta } from '../src/core/store.js';
import type { Suite } from '../src/core/suite.js';

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), '7runs-store-'));
  store = new Store(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const suite: Suite = {
  name: 'demo',
  adapter: { type: 'shell', command: 'node', args: [], prompt_via: 'stdin' },
  defaults: {},
  cases: [{ id: 'c', input: { prompt: 'p', files: [] }, checks: [{ contains: 'ok' }], tags: [] }],
};

function meta(id: string, createdAt: string, label: string | null): RunMeta {
  return {
    id,
    label,
    createdAt,
    tool: { name: '7runs', version: '0.1.0' },
    reps: 1,
    concurrency: 1,
    timeoutMs: 1000,
    filter: null,
    suitePath: '/tmp/suite.yaml',
    suite,
    caseIds: ['c'],
    summary: { cases: 1, reps: 1, executions: 1, passExecutions: 1, failExecutions: 0 },
  };
}

const result: ExecutionResult = {
  caseId: 'c',
  rep: 0,
  passed: true,
  timedOut: false,
  exitCode: 0,
  durationMs: 5,
  infraRetries: 0,
  checks: [{ matcher: 'contains', passed: true }],
};

const raw: RawRecord = {
  caseId: 'c',
  rep: 0,
  prompt: 'p',
  files: [],
  output: 'ok',
  exitCode: 0,
  timedOut: false,
  infraRetries: 0,
  startedAt: '2026-07-17T00:00:00.000Z',
  durationMs: 5,
  checks: [{ matcher: 'contains', passed: true }],
};

describe('Store', () => {
  it('writes a run and reads its meta back', () => {
    store.writeRun(meta('run-1', '2026-07-17T00:00:00.000Z', 'v1'), [result], [raw]);
    const back = store.readMeta('run-1');
    expect(back.id).toBe('run-1');
    expect(back.label).toBe('v1');
    expect(back.summary.executions).toBe(1);
  });

  it('lists runs newest-first', () => {
    store.writeRun(meta('old', '2026-07-17T00:00:00.000Z', null), [result], [raw]);
    store.writeRun(meta('new', '2026-07-17T10:00:00.000Z', 'latest-label'), [result], [raw]);
    const runs = store.listRuns();
    expect(runs.map((r) => r.id)).toEqual(['new', 'old']);
    expect(runs[0]?.passExecutions).toBe(1);
    expect(runs[0]?.executions).toBe(1);
  });

  it('resolves "latest" to the most recent run', () => {
    store.writeRun(meta('old', '2026-07-17T00:00:00.000Z', null), [result], [raw]);
    store.writeRun(meta('new', '2026-07-17T10:00:00.000Z', null), [result], [raw]);
    expect(store.resolveRunId('latest')).toBe('new');
    expect(store.resolveRunId('old')).toBe('old');
    expect(store.resolveRunId('missing')).toBeNull();
  });

  it('returns an empty list when no runs exist', () => {
    expect(store.listRuns()).toEqual([]);
    expect(store.resolveRunId('latest')).toBeNull();
  });
});
