import { describe, expect, it } from 'vitest';
import {
  computeRunMetrics,
  confusionCounts,
  costSummary,
  executionCostUsd,
  latencySummary,
  normalizeModelId,
  percentile,
  precisionRecall,
  regressionThreshold,
  stability,
  wilsonInterval,
} from '../src/core/metrics.js';
import type { ExecutionLike, ModelPrice } from '../src/core/metrics.js';

describe('wilsonInterval', () => {
  it('matches the published value for 8/10 (≈ 49.0%–94.3%)', () => {
    const { low, high } = wilsonInterval(8, 10);
    expect(low).toBeCloseTo(0.4902, 3);
    expect(high).toBeCloseTo(0.9433, 3);
  });

  it('p=0: lower bound is exactly 0 and upper is the honest ceiling (0/5 ≈ 43.4%)', () => {
    const { low, high } = wilsonInterval(0, 5);
    expect(low).toBe(0);
    expect(high).toBeCloseTo(0.4345, 3);
  });

  it('p=1: upper bound is exactly 1 and lower reflects the sample size (5/5)', () => {
    const { low, high } = wilsonInterval(5, 5);
    expect(high).toBe(1);
    expect(low).toBeCloseTo(0.5655, 3); // symmetric mirror of the 0/5 case
  });

  it('N=1: a single passing run proves very little (CI ≈ 20.7%–100%)', () => {
    const { low, high } = wilsonInterval(1, 1);
    expect(low).toBeCloseTo(0.2065, 3);
    expect(high).toBe(1);
  });

  it('N=1 failing: mirror of the passing case', () => {
    const { low, high } = wilsonInterval(0, 1);
    expect(low).toBe(0);
    expect(high).toBeCloseTo(0.7935, 3);
  });

  it('interval always contains the point estimate and stays within [0,1]', () => {
    for (const [passes, n] of [
      [0, 1], [1, 1], [1, 2], [3, 7], [7, 7], [0, 100], [50, 100], [99, 100],
    ] as const) {
      const { low, high } = wilsonInterval(passes, n);
      const p = passes / n;
      expect(low).toBeGreaterThanOrEqual(0);
      expect(high).toBeLessThanOrEqual(1);
      expect(low).toBeLessThanOrEqual(p);
      expect(high).toBeGreaterThanOrEqual(p);
    }
  });

  it('interval narrows as N grows at fixed p', () => {
    const small = wilsonInterval(5, 10);
    const large = wilsonInterval(500, 1000);
    expect(large.high - large.low).toBeLessThan(small.high - small.low);
  });

  it('z=0 collapses the interval to the point estimate', () => {
    const { low, high } = wilsonInterval(3, 4, 0);
    expect(low).toBeCloseTo(0.75, 12);
    expect(high).toBeCloseTo(0.75, 12);
  });

  it('rejects invalid inputs', () => {
    expect(() => wilsonInterval(0, 0)).toThrow(RangeError);
    expect(() => wilsonInterval(1, -1)).toThrow(RangeError);
    expect(() => wilsonInterval(1, 2.5)).toThrow(RangeError);
    expect(() => wilsonInterval(-1, 5)).toThrow(RangeError);
    expect(() => wilsonInterval(6, 5)).toThrow(RangeError);
    expect(() => wilsonInterval(1.5, 5)).toThrow(RangeError);
    expect(() => wilsonInterval(1, 5, -1)).toThrow(RangeError);
    expect(() => wilsonInterval(1, 5, Number.NaN)).toThrow(RangeError);
    expect(() => wilsonInterval(1, 5, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('stability', () => {
  it('classifies all-pass, all-fail, and mixed', () => {
    expect(stability(5, 5)).toBe('stable_pass');
    expect(stability(0, 5)).toBe('stable_fail');
    expect(stability(3, 5)).toBe('flaky');
    expect(stability(1, 5)).toBe('flaky');
    expect(stability(4, 5)).toBe('flaky');
  });

  it('N=1 is never flaky', () => {
    expect(stability(1, 1)).toBe('stable_pass');
    expect(stability(0, 1)).toBe('stable_fail');
  });

  it('rejects invalid inputs', () => {
    expect(() => stability(0, 0)).toThrow(RangeError);
    expect(() => stability(-1, 5)).toThrow(RangeError);
    expect(() => stability(6, 5)).toThrow(RangeError);
    expect(() => stability(2.5, 5)).toThrow(RangeError);
    expect(() => stability(2, 5.5)).toThrow(RangeError);
  });
});

describe('percentile (nearest-rank)', () => {
  it('N=1: every percentile is the single value', () => {
    expect(percentile([42], 0)).toBe(42);
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([42], 100)).toBe(42);
  });

  it('p=0 is the min, p=100 the max', () => {
    expect(percentile([5, 1, 9], 0)).toBe(1);
    expect(percentile([5, 1, 9], 100)).toBe(9);
  });

  it('nearest-rank on 1..100 gives pXX = XX', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile(values, 1)).toBe(1);
  });

  it('p50 of 4 values is the 2nd (ceil(0.5·4)=2)', () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
  });

  it('does not mutate the input and works unsorted', () => {
    const values = [30, 10, 20];
    expect(percentile(values, 50)).toBe(20);
    expect(values).toEqual([30, 10, 20]);
  });

  it('rejects empty input and out-of-range p', () => {
    expect(() => percentile([], 50)).toThrow(RangeError);
    expect(() => percentile([1], -1)).toThrow(RangeError);
    expect(() => percentile([1], 101)).toThrow(RangeError);
    expect(() => percentile([1], Number.NaN)).toThrow(RangeError);
  });
});

describe('latencySummary', () => {
  it('reports p50/p95/max', () => {
    const values = [100, 200, 300, 400, 1000];
    expect(latencySummary(values)).toEqual({ p50: 300, p95: 1000, max: 1000 });
  });
});

const PRICES: Record<string, ModelPrice> = {
  'claude-sonnet-5': { input_per_mtok: 3, output_per_mtok: 15 },
};

describe('executionCostUsd', () => {
  it('prices a fully-reported usage', () => {
    const cost = executionCostUsd(
      { model: 'claude-sonnet-5', input_tokens: 1000, output_tokens: 2000 },
      PRICES,
    );
    expect(cost).toBeCloseTo(0.003 + 0.03, 10);
  });

  it('zero tokens costs zero (known, not unknown)', () => {
    expect(
      executionCostUsd({ model: 'claude-sonnet-5', input_tokens: 0, output_tokens: 0 }, PRICES),
    ).toBe(0);
  });

  it('is null when usage is absent (shell adapter)', () => {
    expect(executionCostUsd(undefined, PRICES)).toBeNull();
  });

  it('is null when the model is missing or unpriced', () => {
    expect(executionCostUsd({ input_tokens: 10, output_tokens: 10 }, PRICES)).toBeNull();
    expect(
      executionCostUsd({ model: 'unknown-model', input_tokens: 10, output_tokens: 10 }, PRICES),
    ).toBeNull();
  });

  it('is null when a token count is missing — partial counts are never priced', () => {
    expect(executionCostUsd({ model: 'claude-sonnet-5', input_tokens: 10 }, PRICES)).toBeNull();
    expect(executionCostUsd({ model: 'claude-sonnet-5', output_tokens: 10 }, PRICES)).toBeNull();
  });

  it('prices a dated model id off its base-alias price entry', () => {
    // Adapters report the resolved snapshot id; the table is keyed by alias.
    const cost = executionCostUsd(
      { model: 'claude-sonnet-5-20251001', input_tokens: 1000, output_tokens: 2000 },
      PRICES,
    );
    expect(cost).toBeCloseTo(0.003 + 0.03, 10);
  });

  it('prices a variant-suffixed model id off its base-alias price entry', () => {
    const cost = executionCostUsd(
      { model: 'claude-sonnet-5[1m]', input_tokens: 1000, output_tokens: 2000 },
      PRICES,
    );
    expect(cost).toBeCloseTo(0.003 + 0.03, 10);
  });
});

describe('normalizeModelId for cost calculation', () => {
  it('strips a trailing -YYYYMMDD snapshot', () => {
    expect(normalizeModelId('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5');
  });

  it('strips a trailing [..] variant suffix', () => {
    expect(normalizeModelId('claude-opus-4-8[1m]')).toBe('claude-opus-4-8');
  });

  it('strips a variant suffix and a snapshot together', () => {
    expect(normalizeModelId('claude-opus-4-8-20251001[1m]')).toBe('claude-opus-4-8');
  });

  it('leaves a base alias unchanged', () => {
    expect(normalizeModelId('claude-sonnet-5')).toBe('claude-sonnet-5');
  });
});

describe('costSummary', () => {
  it('is null when nothing is priceable (never fabricates $0)', () => {
    expect(costSummary([])).toBeNull();
    expect(costSummary([null, null])).toBeNull();
  });

  it('aggregates known costs and counts the unknowns', () => {
    const summary = costSummary([0.01, null, 0.03]);
    expect(summary).not.toBeNull();
    expect(summary?.totalUsd).toBeCloseTo(0.04, 10);
    expect(summary?.meanUsd).toBeCloseTo(0.02, 10);
    expect(summary?.known).toBe(2);
    expect(summary?.unknown).toBe(1);
  });

  it('all-known has zero unknowns', () => {
    const summary = costSummary([0.01, 0.01]);
    expect(summary?.unknown).toBe(0);
  });
});

describe('confusionCounts + precisionRecall', () => {
  it('counts a mixed labeled set', () => {
    const counts = confusionCounts([
      { label: 'positive', predictedPositive: true }, // tp
      { label: 'positive', predictedPositive: false }, // fn
      { label: 'negative', predictedPositive: true }, // fp
      { label: 'negative', predictedPositive: false }, // tn
      { label: 'positive', predictedPositive: true }, // tp
    ]);
    expect(counts).toEqual({ tp: 2, fp: 1, fn: 1, tn: 1 });
    const pr = precisionRecall(counts);
    expect(pr.precision).toBeCloseTo(2 / 3, 10);
    expect(pr.recall).toBeCloseTo(2 / 3, 10);
    expect(pr.f1).toBeCloseTo(2 / 3, 10);
  });

  it('empty input → all-zero counts → all-null metrics', () => {
    expect(confusionCounts([])).toEqual({ tp: 0, fp: 0, fn: 0, tn: 0 });
    expect(precisionRecall({ tp: 0, fp: 0, fn: 0, tn: 0 })).toEqual({
      precision: null,
      recall: null,
      f1: null,
    });
  });

  it('precision is null with no positive predictions; recall still defined', () => {
    const pr = precisionRecall({ tp: 0, fp: 0, fn: 3, tn: 2 });
    expect(pr.precision).toBeNull();
    expect(pr.recall).toBe(0);
    expect(pr.f1).toBeNull();
  });

  it('recall is null with no positive labels; precision still defined', () => {
    const pr = precisionRecall({ tp: 0, fp: 2, fn: 0, tn: 3 });
    expect(pr.precision).toBe(0);
    expect(pr.recall).toBeNull();
    expect(pr.f1).toBeNull();
  });

  it('both defined but zero → f1 is 0, not NaN', () => {
    const pr = precisionRecall({ tp: 0, fp: 1, fn: 1, tn: 0 });
    expect(pr.precision).toBe(0);
    expect(pr.recall).toBe(0);
    expect(pr.f1).toBe(0);
  });

  it('perfect classifier', () => {
    const pr = precisionRecall({ tp: 5, fp: 0, fn: 0, tn: 5 });
    expect(pr).toEqual({ precision: 1, recall: 1, f1: 1 });
  });

  it('rejects negative or fractional counts', () => {
    expect(() => precisionRecall({ tp: -1, fp: 0, fn: 0, tn: 0 })).toThrow(RangeError);
    expect(() => precisionRecall({ tp: 0.5, fp: 0, fn: 0, tn: 0 })).toThrow(RangeError);
  });
});

describe('regressionThreshold', () => {
  it('floors at 0.2 when the binomial noise is small (large N)', () => {
    // 1.96·sqrt(0.25/100) = 0.098 → floor wins
    expect(regressionThreshold(0.5, 100)).toBe(0.2);
  });

  it('uses the binomial term when it exceeds the floor (small N)', () => {
    // 1.96·sqrt(0.25/10) ≈ 0.3099
    expect(regressionThreshold(0.5, 10)).toBeCloseTo(0.3099, 3);
  });

  it('p=0 and p=1 have zero binomial noise → threshold is the 0.2 floor', () => {
    expect(regressionThreshold(0, 5)).toBe(0.2);
    expect(regressionThreshold(1, 5)).toBe(0.2);
  });

  it('rejects invalid inputs', () => {
    expect(() => regressionThreshold(-0.1, 5)).toThrow(RangeError);
    expect(() => regressionThreshold(1.1, 5)).toThrow(RangeError);
    expect(() => regressionThreshold(Number.NaN, 5)).toThrow(RangeError);
    expect(() => regressionThreshold(0.5, 0)).toThrow(RangeError);
    expect(() => regressionThreshold(0.5, 2.5)).toThrow(RangeError);
  });
});

function exec(caseId: string, passed: boolean, durationMs: number, usage?: ExecutionLike['usage']): ExecutionLike {
  return { caseId, passed, durationMs, ...(usage !== undefined ? { usage } : {}) };
}

describe('computeRunMetrics', () => {
  it('rejects empty input', () => {
    expect(() => computeRunMetrics([])).toThrow(RangeError);
  });

  it('single case, N=1, passing', () => {
    const m = computeRunMetrics([exec('a', true, 100)]);
    expect(m.overall).toMatchObject({ executions: 1, passes: 1, passRate: 1 });
    expect(m.overall.ci.low).toBeCloseTo(0.2065, 3);
    expect(m.flakiness).toEqual({ flakyCases: 0, totalCases: 1, rate: 0 });
    expect(m.cases[0]?.stability).toBe('stable_pass');
    expect(m.latency).toEqual({ p50: 100, p95: 100, max: 100 });
    expect(m.cost).toBeNull();
    expect(m.totalAgentTimeMs).toBe(100);
  });

  it('all-fail run', () => {
    const m = computeRunMetrics([exec('a', false, 10), exec('a', false, 20)]);
    expect(m.overall.passRate).toBe(0);
    expect(m.overall.ci.low).toBe(0);
    expect(m.cases[0]?.stability).toBe('stable_fail');
    expect(m.flakiness.rate).toBe(0);
  });

  it('flaky + stable mix: flakiness counts cases, pass rate counts executions', () => {
    const m = computeRunMetrics([
      exec('flaky1', true, 10),
      exec('flaky1', false, 20),
      exec('stable', true, 30),
      exec('stable', true, 40),
    ]);
    expect(m.overall).toMatchObject({ executions: 4, passes: 3 });
    expect(m.flakiness).toEqual({ flakyCases: 1, totalCases: 2, rate: 0.5 });
    const flaky = m.cases.find((c) => c.caseId === 'flaky1');
    expect(flaky?.stability).toBe('flaky');
    expect(flaky?.passRate).toBe(0.5);
    expect(flaky?.latency).toEqual({ p50: 10, p95: 20, max: 20 });
  });

  it('preserves first-seen case order', () => {
    const m = computeRunMetrics([exec('z', true, 1), exec('a', true, 1), exec('z', true, 1)]);
    expect(m.cases.map((c) => c.caseId)).toEqual(['z', 'a']);
    expect(m.cases[0]?.n).toBe(2);
  });

  it('prices costs when usage + price table are available', () => {
    const usage = { model: 'claude-sonnet-5', input_tokens: 1_000_000, output_tokens: 0 };
    const m = computeRunMetrics(
      [exec('a', true, 10, usage), exec('a', true, 10, usage), exec('b', true, 10)],
      PRICES,
    );
    expect(m.cost?.totalUsd).toBeCloseTo(6, 10);
    expect(m.cost?.known).toBe(2);
    expect(m.cost?.unknown).toBe(1);
    expect(m.cases.find((c) => c.caseId === 'a')?.cost?.totalUsd).toBeCloseTo(6, 10);
    expect(m.cases.find((c) => c.caseId === 'b')?.cost).toBeNull();
  });

  it('cost is null (unknown) for shell-style runs without a price table', () => {
    const m = computeRunMetrics([exec('a', true, 10)], {});
    expect(m.cost).toBeNull();
  });
});
