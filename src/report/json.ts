import type { RunMeta } from '../core/store.js';
import type { ExecutionResult } from '../core/store.js';
import type {
  LabeledPrediction,
  ModelPrice,
  PrecisionRecall,
  ConfusionCounts,
  RunMetrics,
} from '../core/metrics.js';
import { computeRunMetrics, confusionCounts, precisionRecall } from '../core/metrics.js';

/**
 * The report data model shared by the JSON and HTML renderers. Built once from
 * a stored run record; rendering never recomputes statistics.
 */
export interface RunReport {
  schema: '7runs-report/1';
  run: {
    id: string;
    suiteName: string;
    label: string | null;
    createdAt: string;
    tool: { name: string; version: string };
    reps: number;
    concurrency: number;
    timeoutMs: number;
    filter: string | null;
    caseCount: number;
    /** Wall-clock duration of the run, or null when an older record omits it. */
    durationMs: number | null;
  };
  metrics: RunMetrics;
  /**
   * Present ONLY when the suite has labeled cases and a positive_when matcher.
   * Computed over executions (one sample per rep). Never
   * fabricated: absence means "not applicable", not zero.
   */
  precisionRecall?: PrecisionRecall & { counts: ConfusionCounts; samples: number };
  /**
   * Present ONLY when the run contains llm_rubric checks: how many judgments
   * were disputed (judges disagreed — counted as fail, listed separately) and
   * which judge transport(s) produced them.
   */
  judge?: {
    rubricChecks: number;
    disputed: number;
    transports: Array<'messages' | 'claude-agent'>;
  };
}

/** Build the report data model from a stored run. */
export function buildReport(
  meta: RunMeta,
  results: ExecutionResult[],
  prices: Readonly<Record<string, ModelPrice>> = {},
): RunReport {
  // Omit precision/recall when there are no labeled cases. Each execution is one sample.
  const labelByCase = new Map<string, 'positive' | 'negative'>();
  for (const c of meta.suite.cases) {
    if (c.label !== undefined) {
      labelByCase.set(c.id, c.label);
    }
  }
  const samples: LabeledPrediction[] = [];
  if (meta.suite.positive_when !== undefined && labelByCase.size > 0) {
    for (const r of results) {
      const label = labelByCase.get(r.caseId);
      if (label !== undefined && r.positive !== undefined) {
        samples.push({ label, predictedPositive: r.positive });
      }
    }
  }
  const pr =
    samples.length > 0
      ? { ...precisionRecall(confusionCounts(samples)), counts: confusionCounts(samples), samples: samples.length }
      : undefined;

  // Judge/disputed summary — only when llm_rubric checks exist in the run.
  const rubricChecks = results.flatMap((r) => r.checks).filter((c) => c.matcher === 'llm_rubric');
  const judgeSummary =
    rubricChecks.length > 0
      ? {
          rubricChecks: rubricChecks.length,
          disputed: rubricChecks.filter((c) => c.verdict === 'disputed').length,
          transports: [
            ...new Set(
              rubricChecks
                .map((c) => c.transport)
                .filter((t): t is 'messages' | 'claude-agent' => t !== undefined),
            ),
          ],
        }
      : undefined;

  return {
    schema: '7runs-report/1',
    run: {
      id: meta.id,
      suiteName: meta.suite.name,
      label: meta.label,
      createdAt: meta.createdAt,
      tool: meta.tool,
      reps: meta.reps,
      concurrency: meta.concurrency,
      timeoutMs: meta.timeoutMs,
      filter: meta.filter,
      caseCount: meta.caseIds.length,
      durationMs: meta.durationMs ?? null,
    },
    metrics: computeRunMetrics(results, prices),
    ...(pr !== undefined ? { precisionRecall: pr } : {}),
    ...(judgeSummary !== undefined ? { judge: judgeSummary } : {}),
  };
}

/** Render the report as pretty-printed JSON. */
export function renderJsonReport(report: RunReport): string {
  return JSON.stringify(report, null, 2) + '\n';
}
