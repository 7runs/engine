/**
 * Pure functions for computing run metrics.
 *
 * Input validation throws RangeError with a precise message: a metrics
 * function must never silently produce a wrong number.
 */

/** Wilson 95% (by default) score interval bounds for a binomial proportion. */
export interface WilsonCI {
  low: number;
  high: number;
}

/**
 * Wilson score interval for `passes` successes out of `n` trials.
 * Never report a bare pass percentage — always alongside this interval.
 */
export function wilsonInterval(passes: number, n: number, z = 1.96): WilsonCI {
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`wilsonInterval: n must be a positive integer, got ${n}`);
  }
  if (!Number.isInteger(passes) || passes < 0 || passes > n) {
    throw new RangeError(`wilsonInterval: passes must be an integer in [0, ${n}], got ${passes}`);
  }
  if (!(z >= 0) || !Number.isFinite(z)) {
    throw new RangeError(`wilsonInterval: z must be a finite number >= 0, got ${z}`);
  }
  const p = passes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return {
    low: Math.max(0, (center - spread) / denom),
    high: Math.min(1, (center + spread) / denom),
  };
}

/** Per-case stability across N reps. `flaky` is the headline problem. */
export type Stability = 'stable_pass' | 'stable_fail' | 'flaky';

export function stability(passes: number, n: number): Stability {
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`stability: n must be a positive integer, got ${n}`);
  }
  if (!Number.isInteger(passes) || passes < 0 || passes > n) {
    throw new RangeError(`stability: passes must be an integer in [0, ${n}], got ${passes}`);
  }
  if (passes === n) return 'stable_pass';
  if (passes === 0) return 'stable_fail';
  return 'flaky';
}

/**
 * Nearest-rank percentile: the smallest value such that at least p% of the
 * data is <= it. p=0 returns the minimum, p=100 the maximum. For N=1 every
 * percentile is the single value.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    throw new RangeError('percentile: values must be non-empty');
  }
  if (!(p >= 0 && p <= 100)) {
    throw new RangeError(`percentile: p must be in [0, 100], got ${p}`);
  }
  const sorted = [...values].sort((a, b) => a - b);
  if (p === 0) {
    return sorted[0] as number;
  }
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(idx, sorted.length - 1)] as number;
}

export interface LatencySummary {
  p50: number;
  p95: number;
  max: number;
}

export function latencySummary(values: readonly number[]): LatencySummary {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: percentile(values, 100),
  };
}

/** Price of one model, in USD per million tokens. */
export interface ModelPrice {
  input_per_mtok: number;
  output_per_mtok: number;
}

/** Structural view of adapter-reported token usage. */
export interface UsageLike {
  input_tokens?: number;
  output_tokens?: number;
  model?: string;
}

/**
 * Reported model ids often carry a dated snapshot (`claude-haiku-4-5-20251001`)
 * or a variant suffix (`claude-opus-4-8[1m]`), while the price table is keyed by
 * the base alias (`claude-haiku-4-5`). Strip a trailing `[...]` suffix and a
 * trailing `-YYYYMMDD` snapshot so an alias entry prices a dated id. Pure and
 * deterministic — the base alias is returned unchanged.
 */
export function normalizeModelId(model: string): string {
  return model.replace(/\[[^\]]*\]\s*$/, '').replace(/-\d{8}$/, '');
}

/** Price for a reported model id: exact key first, then the normalized alias. */
function lookupPrice(
  prices: Readonly<Record<string, ModelPrice>>,
  model: string,
): ModelPrice | undefined {
  return prices[model] ?? prices[normalizeModelId(model)];
}

/**
 * Cost of one execution in USD, or null when it is honestly unknowable:
 * no usage reported (the shell adapter), the model is missing from the price
 * table, or a token count is absent. A partial count is never priced —
 * a fabricated cost is worse than "unknown".
 */
export function executionCostUsd(
  usage: UsageLike | undefined,
  prices: Readonly<Record<string, ModelPrice>>,
): number | null {
  if (usage === undefined || usage.model === undefined) {
    return null;
  }
  const price = lookupPrice(prices, usage.model);
  if (price === undefined) {
    return null;
  }
  if (usage.input_tokens === undefined || usage.output_tokens === undefined) {
    return null;
  }
  return (
    (usage.input_tokens / 1_000_000) * price.input_per_mtok +
    (usage.output_tokens / 1_000_000) * price.output_per_mtok
  );
}

/** Aggregate cost over executions; `unknown` counts un-priceable executions. */
export interface CostSummary {
  totalUsd: number;
  meanUsd: number;
  known: number;
  unknown: number;
}

/**
 * Sum/mean over the priceable executions. Returns null when nothing is
 * priceable — the report must then say "unknown", never 0.
 */
export function costSummary(costs: readonly (number | null)[]): CostSummary | null {
  const known = costs.filter((c): c is number => c !== null);
  if (known.length === 0) {
    return null;
  }
  const totalUsd = known.reduce((a, b) => a + b, 0);
  return {
    totalUsd,
    meanUsd: totalUsd / known.length,
    known: known.length,
    unknown: costs.length - known.length,
  };
}

/** Confusion-matrix counts over labeled cases. */
export interface ConfusionCounts {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
}

/** One labeled case with the agent's per-suite "positive" verdict. */
export interface LabeledPrediction {
  label: 'positive' | 'negative';
  predictedPositive: boolean;
}

export function confusionCounts(items: readonly LabeledPrediction[]): ConfusionCounts {
  const counts: ConfusionCounts = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const item of items) {
    if (item.label === 'positive') {
      if (item.predictedPositive) counts.tp++;
      else counts.fn++;
    } else {
      if (item.predictedPositive) counts.fp++;
      else counts.tn++;
    }
  }
  return counts;
}

/**
 * Precision / recall / F1. A metric whose denominator is zero is null
 * (undefined), never fabricated as 0 or 1. F1 is null if either component is
 * null, and 0 when both are defined but zero.
 */
export interface PrecisionRecall {
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export function precisionRecall(c: ConfusionCounts): PrecisionRecall {
  for (const [key, value] of Object.entries(c)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`precisionRecall: ${key} must be a non-negative integer, got ${value}`);
    }
  }
  const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : null;
  let f1: number | null = null;
  if (precision !== null && recall !== null) {
    f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  }
  return { precision, recall, f1 };
}

/**
 * Noise threshold for regression detection:
 *   max(0.2, z * sqrt(p * (1 - p) / n))
 * A pass-rate drop is only a regression when it exceeds this — statistical
 * noise is never flagged.
 */
export function regressionThreshold(passRate: number, n: number, z = 1.96): number {
  if (!(passRate >= 0 && passRate <= 1)) {
    throw new RangeError(`regressionThreshold: passRate must be in [0, 1], got ${passRate}`);
  }
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`regressionThreshold: n must be a positive integer, got ${n}`);
  }
  return Math.max(0.2, z * Math.sqrt((passRate * (1 - passRate)) / n));
}

/** Structural view of one recorded execution (store's ExecutionResult fits). */
export interface ExecutionLike {
  caseId: string;
  passed: boolean;
  durationMs: number;
  usage?: UsageLike;
}

export interface CaseMetrics {
  caseId: string;
  n: number;
  passes: number;
  passRate: number;
  ci: WilsonCI;
  stability: Stability;
  latency: LatencySummary;
  cost: CostSummary | null;
}

export interface RunMetrics {
  overall: { executions: number; passes: number; passRate: number; ci: WilsonCI };
  flakiness: { flakyCases: number; totalCases: number; rate: number };
  latency: LatencySummary;
  cost: CostSummary | null;
  /** Sum of per-execution agent durations (not run wall-clock). */
  totalAgentTimeMs: number;
  cases: CaseMetrics[];
}

/** Aggregate a run's executions into the full per-case + per-run metric set. */
export function computeRunMetrics(
  executions: readonly ExecutionLike[],
  prices: Readonly<Record<string, ModelPrice>> = {},
): RunMetrics {
  if (executions.length === 0) {
    throw new RangeError('computeRunMetrics: executions must be non-empty');
  }

  // Group by caseId, preserving first-seen order.
  const byCase = new Map<string, ExecutionLike[]>();
  for (const exec of executions) {
    const bucket = byCase.get(exec.caseId);
    if (bucket === undefined) {
      byCase.set(exec.caseId, [exec]);
    } else {
      bucket.push(exec);
    }
  }

  const allCosts = executions.map((e) => executionCostUsd(e.usage, prices));

  const cases: CaseMetrics[] = [...byCase.entries()].map(([caseId, execs]) => {
    const n = execs.length;
    const passes = execs.filter((e) => e.passed).length;
    return {
      caseId,
      n,
      passes,
      passRate: passes / n,
      ci: wilsonInterval(passes, n),
      stability: stability(passes, n),
      latency: latencySummary(execs.map((e) => e.durationMs)),
      cost: costSummary(execs.map((e) => executionCostUsd(e.usage, prices))),
    };
  });

  const totalPasses = executions.filter((e) => e.passed).length;
  const flakyCases = cases.filter((c) => c.stability === 'flaky').length;

  return {
    overall: {
      executions: executions.length,
      passes: totalPasses,
      passRate: totalPasses / executions.length,
      ci: wilsonInterval(totalPasses, executions.length),
    },
    flakiness: {
      flakyCases,
      totalCases: cases.length,
      rate: flakyCases / cases.length,
    },
    latency: latencySummary(executions.map((e) => e.durationMs)),
    cost: costSummary(allCosts),
    totalAgentTimeMs: executions.reduce((a, e) => a + e.durationMs, 0),
    cases,
  };
}
