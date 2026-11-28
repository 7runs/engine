import { describe, expect, it } from 'vitest';
import { compareRuns } from '../src/core/compare.js';
import type { ExecutionResult, RunMeta } from '../src/core/store.js';
import type { Suite } from '../src/core/suite.js';

function suiteOf(name: string): Suite {
  return {
    name,
    adapter: { type: 'shell', command: 'node', args: [], prompt_via: 'stdin' },
    defaults: {},
    cases: [{ id: 'c', input: { prompt: 'p', files: [] }, checks: [{ contains: 'x' }], tags: [] }],
  };
}

function meta(id: string, suiteName = 'demo'): RunMeta {
  return {
    id,
    label: null,
    createdAt: '2026-07-17T00:00:00.000Z',
    tool: { name: '7runs', version: '0.1.0' },
    reps: 5,
    concurrency: 1,
    timeoutMs: 1000,
    filter: null,
    suitePath: '/tmp',
    suite: suiteOf(suiteName),
    caseIds: [],
    summary: { cases: 0, reps: 0, executions: 0, passExecutions: 0, failExecutions: 0 },
  };
}

/** Build executions for one case: `passes` of `n` reps passed. */
function execs(caseId: string, passes: number, n: number): ExecutionResult[] {
  return Array.from({ length: n }, (_, rep) => ({
    caseId,
    rep,
    passed: rep < passes,
    timedOut: false,
    exitCode: 0,
    durationMs: 10,
    infraRetries: 0,
    checks: [{ matcher: 'contains', passed: rep < passes }],
  }));
}

function verdictOf(a: ExecutionResult[], b: ExecutionResult[], caseId = 'c') {
  const comparison = compareRuns(meta('A'), a, meta('B'), b);
  return comparison.cases.find((c) => c.caseId === caseId);
}

describe('compareRuns — verdicts', () => {
  it('identical perfect runs → unchanged, no regressions', () => {
    const comparison = compareRuns(meta('A'), execs('c', 5, 5), meta('B'), execs('c', 5, 5));
    expect(comparison.cases[0]?.verdict).toBe('unchanged');
    expect(comparison.hasRegressions).toBe(false);
    expect(comparison.counts).toEqual({
      improved: 0, regressed: 0, unchanged: 1, still_flaky: 0, new: 0, removed: 0,
    });
  });

  it('a drop exactly AT the noise threshold is NOT a regression (strictly beyond only)', () => {
    // p_A = 1 → threshold = max(0.2, 0) = 0.2; 5/5 → 4/5 is Δ −0.2 exactly.
    const c = verdictOf(execs('c', 5, 5), execs('c', 4, 5));
    expect(c?.threshold).toBe(0.2);
    expect(c?.delta).toBeCloseTo(-0.2, 12);
    expect(c?.verdict).toBe('unchanged');
  });

  it('a drop beyond the threshold → regressed', () => {
    // 5/5 → 1/5: Δ −0.8 < −0.2
    const c = verdictOf(execs('c', 5, 5), execs('c', 1, 5));
    expect(c?.verdict).toBe('regressed');
  });

  it('all-pass → all-fail → regressed (N=1 edge)', () => {
    const c = verdictOf(execs('c', 1, 1), execs('c', 0, 1));
    expect(c?.threshold).toBe(0.2); // p=1 → binomial term 0
    expect(c?.verdict).toBe('regressed');
  });

  it('a rise beyond the threshold → improved', () => {
    // p_A = 0.2, N = 5 → threshold = max(0.2, 1.96·√(0.16/5)) ≈ 0.3506; Δ +0.8
    const c = verdictOf(execs('c', 1, 5), execs('c', 5, 5));
    expect(c?.threshold).toBeCloseTo(0.3506, 3);
    expect(c?.verdict).toBe('improved');
  });

  it('flaky in both runs within noise → still_flaky', () => {
    // 3/5 → 2/5: p=0.6, threshold ≈ 0.4293, Δ −0.2 within noise; both flaky
    const c = verdictOf(execs('c', 3, 5), execs('c', 2, 5));
    expect(c?.verdict).toBe('still_flaky');
  });

  it('regression takes precedence over still_flaky', () => {
    // 4/5 → 1/5: both flaky, but Δ −0.6 beyond threshold ≈ 0.3506
    const c = verdictOf(execs('c', 4, 5), execs('c', 1, 5));
    expect(c?.verdict).toBe('regressed');
  });

  it('stable_fail → stable_fail → unchanged (not still_flaky)', () => {
    const c = verdictOf(execs('c', 0, 5), execs('c', 0, 5));
    expect(c?.verdict).toBe('unchanged');
  });

  it('case only in B → new; case only in A → removed', () => {
    const comparison = compareRuns(
      meta('A'),
      [...execs('kept', 5, 5), ...execs('gone', 5, 5)],
      meta('B'),
      [...execs('kept', 5, 5), ...execs('added', 5, 5)],
    );
    const byId = new Map(comparison.cases.map((c) => [c.caseId, c]));
    expect(byId.get('gone')?.verdict).toBe('removed');
    expect(byId.get('gone')?.b).toBeNull();
    expect(byId.get('added')?.verdict).toBe('new');
    expect(byId.get('added')?.a).toBeNull();
    // new/removed never count as regressions on their own
    expect(comparison.hasRegressions).toBe(false);
  });

  it('uneven reps: threshold uses min(N_A, N_B) — the conservative band', () => {
    // A: 50/100, B: 2/5. threshold = max(0.2, 1.96·√(0.25/5)) ≈ 0.4382 (not 0.098 from N=100)
    const c = verdictOf(execs('c', 50, 100), execs('c', 2, 5));
    expect(c?.threshold).toBeCloseTo(0.4382, 3);
    expect(c?.verdict).toBe('still_flaky'); // Δ −0.1 within the wide band, flaky both sides
  });

  it('noise is never flagged as regression: small drops within the 0.2 floor', () => {
    // 90/100 → 75/100: Δ −0.15 within threshold 0.2 → not regressed;
    // both runs are mixed, so the honest verdict is still_flaky.
    const flakyBoth = verdictOf(execs('c', 90, 100), execs('c', 75, 100));
    expect(flakyBoth?.verdict).toBe('still_flaky');

    // 100/100 → 85/100: Δ −0.15 within threshold, baseline was stable → unchanged.
    const stableBaseline = verdictOf(execs('c', 100, 100), execs('c', 85, 100));
    expect(stableBaseline?.verdict).toBe('unchanged');
  });
});

describe('compareRuns — summary', () => {
  it('overall delta with both CIs side by side', () => {
    const comparison = compareRuns(meta('A'), execs('c', 4, 5), meta('B'), execs('c', 2, 5));
    expect(comparison.overall.a.passRate).toBeCloseTo(0.8, 12);
    expect(comparison.overall.b.passRate).toBeCloseTo(0.4, 12);
    expect(comparison.overall.delta).toBeCloseTo(-0.4, 12);
    expect(comparison.overall.a.ci.low).toBeCloseTo(0.3755, 3);
    expect(comparison.overall.b.ci.high).toBeGreaterThan(comparison.overall.b.ci.low);
  });

  it('counts sum to the number of compared cases', () => {
    const comparison = compareRuns(
      meta('A'),
      [...execs('a', 5, 5), ...execs('b', 1, 5), ...execs('gone', 5, 5)],
      meta('B'),
      [...execs('a', 5, 5), ...execs('b', 5, 5), ...execs('added', 0, 5)],
    );
    const total = Object.values(comparison.counts).reduce((x, y) => x + y, 0);
    expect(total).toBe(comparison.cases.length);
    expect(total).toBe(4);
  });

  it('flags a suite-name mismatch', () => {
    const comparison = compareRuns(
      meta('A', 'suite-one'), execs('c', 5, 5),
      meta('B', 'suite-two'), execs('c', 5, 5),
    );
    expect(comparison.suiteMismatch).toBe(true);
  });

  it('carries run identity for both sides', () => {
    const comparison = compareRuns(meta('A'), execs('c', 1, 1), meta('B'), execs('c', 1, 1));
    expect(comparison.a.id).toBe('A');
    expect(comparison.b.id).toBe('B');
  });

  it('rejects empty runs', () => {
    expect(() => compareRuns(meta('A'), [], meta('B'), execs('c', 1, 1))).toThrow(RangeError);
    expect(() => compareRuns(meta('A'), execs('c', 1, 1), meta('B'), [])).toThrow(RangeError);
  });

  it('preserves baseline case order, then B-only cases', () => {
    const comparison = compareRuns(
      meta('A'),
      [...execs('z', 1, 1), ...execs('a', 1, 1)],
      meta('B'),
      [...execs('new1', 1, 1), ...execs('a', 1, 1), ...execs('z', 1, 1)],
    );
    expect(comparison.cases.map((c) => c.caseId)).toEqual(['z', 'a', 'new1']);
  });
});
