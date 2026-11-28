import type { ExecutionResult, RunMeta } from './store.js';
import { regressionThreshold, stability, wilsonInterval } from './metrics.js';
import type { Stability, WilsonCI } from './metrics.js';

/**
 * Compare two runs without performing I/O.
 *
 * A case counts as `regressed` ONLY when its pass rate dropped by more than the
 * noise threshold max(0.2, 1.96·√(p·(1−p)/N)) — statistical noise is never
 * flagged. Threshold parameters: p = the baseline (A)
 * pass rate; N = min(N_A, N_B) — the conservative choice: fewer samples widen
 * the noise band, so uneven-rep comparisons under-flag rather than over-flag.
 *
 * Verdict precedence for cases present in both runs:
 *   regressed / improved (beyond threshold) → still_flaky (flaky in BOTH,
 *   within noise) → unchanged.
 */

export type CaseVerdict = 'improved' | 'regressed' | 'unchanged' | 'still_flaky' | 'new' | 'removed';

/** Per-case aggregate for one side of the comparison. */
export interface CaseSide {
  n: number;
  passes: number;
  passRate: number;
  ci: WilsonCI;
  stability: Stability;
}

export interface CaseComparison {
  caseId: string;
  verdict: CaseVerdict;
  /** null when the case is absent from that run (new/removed). */
  a: CaseSide | null;
  b: CaseSide | null;
  /** b.passRate − a.passRate; null unless present in both runs. */
  delta: number | null;
  /** The noise threshold applied; null unless present in both runs. */
  threshold: number | null;
}

/** Identity of one compared run. */
export interface RunRef {
  id: string;
  label: string | null;
  createdAt: string;
  suiteName: string;
}

export interface OverallSide {
  executions: number;
  passes: number;
  passRate: number;
  ci: WilsonCI;
}

export interface RunComparison {
  a: RunRef;
  b: RunRef;
  overall: { a: OverallSide; b: OverallSide; delta: number };
  cases: CaseComparison[];
  counts: Record<CaseVerdict, number>;
  hasRegressions: boolean;
  /** True when the two runs come from suites with different names. */
  suiteMismatch: boolean;
}

function sideFor(executions: ExecutionResult[]): CaseSide {
  const n = executions.length;
  const passes = executions.filter((e) => e.passed).length;
  return {
    n,
    passes,
    passRate: passes / n,
    ci: wilsonInterval(passes, n),
    stability: stability(passes, n),
  };
}

function overallFor(results: ExecutionResult[]): OverallSide {
  const executions = results.length;
  const passes = results.filter((r) => r.passed).length;
  return { executions, passes, passRate: passes / executions, ci: wilsonInterval(passes, executions) };
}

function groupByCase(results: ExecutionResult[]): Map<string, ExecutionResult[]> {
  const byCase = new Map<string, ExecutionResult[]>();
  for (const r of results) {
    const bucket = byCase.get(r.caseId);
    if (bucket === undefined) {
      byCase.set(r.caseId, [r]);
    } else {
      bucket.push(r);
    }
  }
  return byCase;
}

/** Diff two stored runs case-by-case (A = baseline, B = candidate). */
export function compareRuns(
  metaA: RunMeta,
  resultsA: ExecutionResult[],
  metaB: RunMeta,
  resultsB: ExecutionResult[],
): RunComparison {
  if (resultsA.length === 0 || resultsB.length === 0) {
    throw new RangeError('compareRuns: both runs must contain at least one execution');
  }

  const byCaseA = groupByCase(resultsA);
  const byCaseB = groupByCase(resultsB);

  // Baseline order first, then B-only cases in B order.
  const caseIds = [...byCaseA.keys()];
  for (const id of byCaseB.keys()) {
    if (!byCaseA.has(id)) {
      caseIds.push(id);
    }
  }

  const cases: CaseComparison[] = caseIds.map((caseId) => {
    const inA = byCaseA.get(caseId);
    const inB = byCaseB.get(caseId);

    if (inA === undefined) {
      return { caseId, verdict: 'new', a: null, b: sideFor(inB as ExecutionResult[]), delta: null, threshold: null };
    }
    if (inB === undefined) {
      return { caseId, verdict: 'removed', a: sideFor(inA), b: null, delta: null, threshold: null };
    }

    const a = sideFor(inA);
    const b = sideFor(inB);
    const threshold = regressionThreshold(a.passRate, Math.min(a.n, b.n));
    const delta = b.passRate - a.passRate;

    let verdict: CaseVerdict;
    if (delta < -threshold) {
      verdict = 'regressed';
    } else if (delta > threshold) {
      verdict = 'improved';
    } else if (a.stability === 'flaky' && b.stability === 'flaky') {
      verdict = 'still_flaky';
    } else {
      verdict = 'unchanged';
    }
    return { caseId, verdict, a, b, delta, threshold };
  });

  const counts: Record<CaseVerdict, number> = {
    improved: 0,
    regressed: 0,
    unchanged: 0,
    still_flaky: 0,
    new: 0,
    removed: 0,
  };
  for (const c of cases) {
    counts[c.verdict]++;
  }

  const overallA = overallFor(resultsA);
  const overallB = overallFor(resultsB);

  return {
    a: runRef(metaA),
    b: runRef(metaB),
    overall: { a: overallA, b: overallB, delta: overallB.passRate - overallA.passRate },
    cases,
    counts,
    hasRegressions: counts.regressed > 0,
    suiteMismatch: metaA.suite.name !== metaB.suite.name,
  };
}

function runRef(meta: RunMeta): RunRef {
  return { id: meta.id, label: meta.label, createdAt: meta.createdAt, suiteName: meta.suite.name };
}
