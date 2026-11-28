import { UsageError } from '../errors.js';
import { compareRuns } from '../core/compare.js';
import type { CaseComparison, RunComparison } from '../core/compare.js';
import { Store, DEFAULT_STORE_ROOT } from '../core/store.js';
import { printJson, type GlobalOptions } from './output.js';

export interface CompareCommandOptions {
  out?: string;
}

/**
 * `7runs compare <run-A> <run-B>` — regression report between two runs.
 * Exit code 1 when regressions are found (beyond the noise threshold only).
 */
export function compareCommand(
  idA: string,
  idB: string,
  opts: CompareCommandOptions,
  global: GlobalOptions,
): void {
  const store = new Store(opts.out ?? DEFAULT_STORE_ROOT);
  const resolvedA = store.resolveRunId(idA);
  if (resolvedA === null) {
    throw new UsageError(`run not found: ${idA}`);
  }
  const resolvedB = store.resolveRunId(idB);
  if (resolvedB === null) {
    throw new UsageError(`run not found: ${idB}`);
  }

  const comparison = compareRuns(
    store.readMeta(resolvedA),
    store.readResults(resolvedA),
    store.readMeta(resolvedB),
    store.readResults(resolvedB),
  );

  if (global.json) {
    printJson(comparison);
  } else {
    printComparison(comparison, global);
  }

  if (comparison.hasRegressions) {
    process.exitCode = 1;
  }
}

/** Shared text rendering (also used by `run --ci`). */
export function printComparison(comparison: RunComparison, global: GlobalOptions): void {
  if (global.quiet) {
    process.stdout.write(comparison.hasRegressions ? 'regressions\n' : 'ok\n');
    return;
  }
  const { a, b, overall, counts } = comparison;

  process.stdout.write(`Baseline A: ${a.id}${a.label ? ` (${a.label})` : ''}\n`);
  process.stdout.write(`Candidate B: ${b.id}${b.label ? ` (${b.label})` : ''}\n`);
  if (comparison.suiteMismatch) {
    process.stdout.write(
      `warning: comparing different suites ('${a.suiteName}' vs '${b.suiteName}') — verdicts match by case id\n`,
    );
  }
  process.stdout.write(
    `Overall: ${pct(overall.a.passRate)} ${ci(comparison, 'a')} → ${pct(overall.b.passRate)} ${ci(comparison, 'b')} · Δ ${pp(overall.delta)}\n`,
  );
  process.stdout.write(
    `Verdicts: ${counts.regressed} regressed · ${counts.improved} improved · ${counts.unchanged} unchanged · ${counts.still_flaky} still_flaky · ${counts.new} new · ${counts.removed} removed\n\n`,
  );

  for (const c of comparison.cases) {
    process.stdout.write(`  ${caseLine(c)}\n`);
  }
  process.stdout.write(
    comparison.hasRegressions
      ? `\nRESULT: regressions found (beyond the noise threshold) — exit 1\n`
      : `\nRESULT: no regressions beyond the noise threshold\n`,
  );
}

function caseLine(c: CaseComparison): string {
  const mark =
    c.verdict === 'regressed' ? '✗' : c.verdict === 'improved' ? '✓' : c.verdict === 'still_flaky' ? '~' : '·';
  if (c.a === null) {
    return `${mark} ${c.caseId}: (absent) → ${c.b?.passes}/${c.b?.n} — NEW`;
  }
  if (c.b === null) {
    return `${mark} ${c.caseId}: ${c.a.passes}/${c.a.n} → (absent) — REMOVED`;
  }
  const detail =
    c.delta !== null && c.threshold !== null
      ? ` (Δ ${pp(c.delta)}, noise threshold ±${(c.threshold * 100).toFixed(1)}pp)`
      : '';
  return `${mark} ${c.caseId}: ${c.a.passes}/${c.a.n} → ${c.b.passes}/${c.b.n}${detail} — ${c.verdict.toUpperCase()}`;
}

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function pp(x: number): string {
  const signed = x > 0 ? `+${(x * 100).toFixed(1)}` : (x * 100).toFixed(1);
  return `${signed}pp`;
}

function ci(comparison: RunComparison, side: 'a' | 'b'): string {
  const s = comparison.overall[side];
  return `(95% CI ${pct(s.ci.low)}–${pct(s.ci.high)})`;
}
