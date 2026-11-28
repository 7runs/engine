import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildReport, renderJsonReport } from '../src/report/json.js';
import type { RunReport } from '../src/report/json.js';
import { renderHtmlReport } from '../src/report/html.js';
import { runSuite } from '../src/core/runner.js';
import { parseSuite } from '../src/core/suite.js';
import { Store } from '../src/core/store.js';
import type { ExecutionResult, RunMeta } from '../src/core/store.js';
import { createAdapter } from '../src/adapters/index.js';

const counterAgent = fileURLToPath(new URL('./fixtures/counter-agent.mjs', import.meta.url));
const fixedNow = () => new Date('2026-07-17T00:00:00.000Z');

let storeRoot: string;
let store: Store;
beforeEach(() => {
  storeRoot = mkdtempSync(path.join(tmpdir(), '7runs-rep-'));
  store = new Store(storeRoot);
});
afterEach(() => rmSync(storeRoot, { recursive: true, force: true }));

function syntheticMeta(over: Partial<RunMeta> = {}): RunMeta {
  return {
    id: 'run-x',
    label: 'prompt-v2',
    createdAt: '2026-07-17T00:00:00.000Z',
    tool: { name: '7runs', version: '0.1.0' },
    reps: 5,
    concurrency: 4,
    timeoutMs: 30_000,
    filter: null,
    suitePath: '/tmp',
    suite: {
      name: 'my <suite> & "friends"',
      adapter: { type: 'shell', command: 'node', args: [], prompt_via: 'stdin' },
      defaults: {},
      cases: [{ id: 'c1', input: { prompt: 'p', files: [] }, checks: [{ contains: 'x' }], tags: [] }],
    },
    caseIds: ['c1'],
    summary: { cases: 1, reps: 5, executions: 5, passExecutions: 4, failExecutions: 1 },
    durationMs: 1234,
    ...over,
  };
}

function syntheticResults(): ExecutionResult[] {
  return [true, true, false, true, true].map((passed, rep) => ({
    caseId: 'c1',
    rep,
    passed,
    timedOut: false,
    exitCode: 0,
    durationMs: 100 + rep,
    infraRetries: 0,
    checks: [{ matcher: 'contains', passed }],
  }));
}

describe('buildReport + renderJsonReport', () => {
  it('builds the full data model with Wilson CI, flakiness, latency, cost', () => {
    const report = buildReport(syntheticMeta(), syntheticResults());
    expect(report.schema).toBe('7runs-report/1');
    expect(report.run.suiteName).toBe('my <suite> & "friends"');
    expect(report.run.durationMs).toBe(1234);
    expect(report.metrics.overall.passes).toBe(4);
    expect(report.metrics.overall.ci.low).toBeCloseTo(0.376, 2); // Wilson 4/5
    expect(report.metrics.flakiness.rate).toBe(1);
    expect(report.metrics.cases[0]?.stability).toBe('flaky');
    expect(report.metrics.cost).toBeNull();
    // precision/recall omitted entirely for an unlabeled suite
    expect(report.precisionRecall).toBeUndefined();
  });

  it('renders parseable JSON that round-trips', () => {
    const report = buildReport(syntheticMeta(), syntheticResults());
    const parsed = JSON.parse(renderJsonReport(report)) as RunReport;
    expect(parsed.metrics.overall.executions).toBe(5);
    expect(parsed.precisionRecall).toBeUndefined();
  });

  it('durationMs is null for records without duration metadata', () => {
    const meta = syntheticMeta();
    delete meta.durationMs;
    expect(buildReport(meta, syntheticResults()).run.durationMs).toBeNull();
  });
});

describe('renderHtmlReport', () => {
  const html = renderHtmlReport(buildReport(syntheticMeta(), syntheticResults()));

  it('is self-contained: no external URLs, scripts, or imports', () => {
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/@import|<link/i);
  });

  it('shows the pass rate with the Wilson CI, never bare', () => {
    expect(html).toContain('80.0%');
    expect(html).toContain('95% CI');
  });

  it('shows flakiness, latency, and cost (unknown for shell runs)', () => {
    expect(html).toContain('Flakiness');
    expect(html).toContain('flaky');
    expect(html).toContain('p50');
    expect(html).toContain('unknown');
    expect(html).toContain('adapter reported no token usage');
  });

  it('escapes user-provided strings', () => {
    expect(html).toContain('my &lt;suite&gt; &amp; &quot;friends&quot;');
    expect(html).not.toContain('my <suite>');
  });

  it('supports dark mode and RTL-safe markup', () => {
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('dir="auto"');
    expect(html).toContain('margin-inline');
  });

  it('omits the precision/recall section when not applicable', () => {
    expect(html).not.toContain('Precision / Recall');
  });

  it('renders the precision/recall section when present', () => {
    const report = buildReport(syntheticMeta(), syntheticResults());
    report.precisionRecall = {
      precision: 0.75,
      recall: 0.6,
      f1: 2 * (0.75 * 0.6) / (0.75 + 0.6),
      counts: { tp: 3, fp: 1, fn: 2, tn: 4 },
    };
    const withPr = renderHtmlReport(report);
    expect(withPr).toContain('Precision / Recall');
    expect(withPr).toContain('75.0%');
    expect(withPr).toContain('3 / 1 / 2 / 4');
  });

  it('prices costs when a price table applies', () => {
    const results = syntheticResults().map((r) => ({
      ...r,
      usage: { model: 'm', input_tokens: 1_000_000, output_tokens: 0 },
    }));
    const priced = renderHtmlReport(
      buildReport(syntheticMeta(), results, { m: { input_per_mtok: 3, output_per_mtok: 15 } }),
    );
    expect(priced).toContain('$15.0000'); // 5 executions × $3
    expect(priced).not.toContain('unknown');
  });
});

describe('end-to-end: run (flaky agent) → stored record → report files', () => {
  it('produces correct flakiness in a real report from a real run', async () => {
    const counterFile = path.join(storeRoot, 'counter.txt');
    const suite = parseSuite({
      name: 'e2e-report',
      adapter: { type: 'shell', command: 'node', args: [counterAgent], env: { COUNTER_FILE: counterFile } },
      cases: [{ id: 'flaky-case', input: { prompt: 'go' }, checks: [{ equals: 'PASS' }] }],
    });
    const { meta } = await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 5,
      concurrency: 1,
      runId: 'e2e-run',
      now: fixedNow,
    });
    expect(meta.durationMs).toBeGreaterThan(0);

    const report = buildReport(store.readMeta('e2e-run'), store.readResults('e2e-run'));
    expect(report.metrics.overall.passes).toBe(4);
    expect(report.metrics.cases[0]?.stability).toBe('flaky');

    const { jsonPath, htmlPath } = store.writeReport(
      'e2e-run',
      renderJsonReport(report),
      renderHtmlReport(report),
    );
    expect(existsSync(jsonPath)).toBe(true);
    expect(existsSync(htmlPath)).toBe(true);
    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('flaky-case');
    expect(html).toContain('4/5');
    expect(html).toContain('95% CI');
  });
});
