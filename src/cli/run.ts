import { createAdapter } from '../adapters/index.js';
import { UsageError } from '../errors.js';
import { loadConfig } from '../core/config.js';
import { isLlmRubricCheck } from '../core/matchers/index.js';
import {
  Judge,
  createJudgeTransport,
  DEFAULT_JUDGE_MODEL,
  DEFAULT_JUDGE_TRANSPORT,
} from '../core/judge.js';
import { loadSuite, type AdapterConfig } from '../core/suite.js';
import { runSuite, DEFAULT_REPS, DEFAULT_CONCURRENCY, DEFAULT_TIMEOUT_S } from '../core/runner.js';
import type { ExecutionResult } from '../core/store.js';
import { Store, DEFAULT_STORE_ROOT } from '../core/store.js';
import { compareRuns } from '../core/compare.js';
import { printComparison } from './compare.js';
import { parsePositiveInt, printJson, type GlobalOptions } from './output.js';

export interface RunCommandOptions {
  reps?: string;
  concurrency?: string;
  filter?: string;
  label?: string;
  out?: string;
  ci?: boolean;
  baseline?: string;
}

/**
 * `7runs run <suite.yaml>` — execute a suite and persist an immutable run record.
 * Thin: parse flags, call the runner, print. No business logic here.
 */
export async function runCommand(
  suitePath: string,
  opts: RunCommandOptions,
  global: GlobalOptions,
  toolVersion: string,
  startEvaluation?: (adapter: AdapterConfig['type']) => void,
  beforePrepare?: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const repsFlag = opts.reps !== undefined ? parseFlagInt(opts.reps, '--reps') : undefined;
  const concurrencyFlag =
    opts.concurrency !== undefined ? parseFlagInt(opts.concurrency, '--concurrency') : undefined;

  const { suite, suiteDir } = loadSuite(suitePath);
  const config = loadConfig();
  const adapter = createAdapter(suite.adapter);
  const store = new Store(opts.out ?? DEFAULT_STORE_ROOT);

  // CI mode: resolve the baseline BEFORE running — otherwise `latest` would
  // resolve to the run we are about to create.
  let baselineId: string | null = null;
  if (opts.ci === true) {
    if (opts.baseline === undefined) {
      throw new UsageError('--ci requires --baseline <run-id>');
    }
    baselineId = store.resolveRunId(opts.baseline);
    if (baselineId === null) {
      throw new UsageError(`baseline run not found: ${opts.baseline}`);
    }
  } else if (opts.baseline !== undefined) {
    throw new UsageError('--baseline requires --ci');
  }

  // Precedence: CLI flag → suite defaults → 7runs.yaml defaults → built-in.
  const reps = repsFlag ?? suite.defaults.reps ?? config.defaults?.reps ?? DEFAULT_REPS;
  const concurrency =
    concurrencyFlag ?? suite.defaults.concurrency ?? config.defaults?.concurrency ?? DEFAULT_CONCURRENCY;
  const timeoutMs =
    (suite.defaults.timeout_s ?? config.defaults?.timeout_s ?? DEFAULT_TIMEOUT_S) * 1000;

  // Construct the judge only when the suite actually uses llm_rubric.
  // Model and transport fall back from suite defaults to 7runs.yaml, then to built-in defaults.
  const needsJudge = suite.cases.some((c) => c.checks.some((check) => isLlmRubricCheck(check)));
  const judgeModel = suite.defaults.judge_model ?? config.judge?.model ?? DEFAULT_JUDGE_MODEL;
  const judgeTransport =
    suite.defaults.judge_transport ?? config.judge?.transport ?? DEFAULT_JUDGE_TRANSPORT;
  const judge = needsJudge
    ? new Judge(createJudgeTransport(judgeTransport), judgeModel, judgeTransport)
    : undefined;

  startEvaluation?.(suite.adapter.type);
  const { meta, results, dir } = await runSuite(suite, suiteDir, adapter, store, {
    reps,
    concurrency,
    timeoutMs,
    signal,
    ...(beforePrepare !== undefined ? { beforePrepare } : {}),
    ...(judge !== undefined ? { judge } : {}),
    ...(opts.filter !== undefined ? { filter: opts.filter } : {}),
    ...(opts.label !== undefined ? { label: opts.label } : {}),
    toolVersion,
  });

  const perCase = perCaseCounts(meta.caseIds, meta.reps, results);

  // CI mode: compare against the baseline; regressions turn the build red.
  const comparison =
    baselineId !== null
      ? compareRuns(store.readMeta(baselineId), store.readResults(baselineId), meta, results)
      : null;

  if (global.json) {
    printJson({
      id: meta.id,
      dir,
      label: meta.label,
      reps: meta.reps,
      concurrency: meta.concurrency,
      summary: meta.summary,
      cases: perCase,
      ...(comparison !== null ? { comparison } : {}),
    });
  } else if (global.quiet) {
    process.stdout.write(`${meta.id}\n`);
  } else {
    const { summary } = meta;
    process.stdout.write(`Run ${meta.id}${meta.label ? ` (${meta.label})` : ''}\n`);
    process.stdout.write(`Suite: ${suite.name}  ·  ${summary.cases} cases × ${meta.reps} reps\n`);
    process.stdout.write(`Stored: ${dir}\n\n`);
    for (const c of perCase) {
      process.stdout.write(`  ${c.caseId}: ${c.passes}/${c.reps} passed\n`);
    }
    process.stdout.write(
      `\n${summary.passExecutions}/${summary.executions} executions passed\n`,
    );
    if (comparison !== null) {
      process.stdout.write(`\n=== CI comparison vs baseline ===\n`);
      printComparison(comparison, global);
    }
  }

  if (comparison !== null && comparison.hasRegressions) {
    process.exitCode = 1;
  }
}

function parseFlagInt(value: string, flag: string): number {
  try {
    return parsePositiveInt(value, flag);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
}

function perCaseCounts(
  caseIds: string[],
  reps: number,
  results: ExecutionResult[],
): Array<{ caseId: string; passes: number; reps: number }> {
  return caseIds.map((caseId) => {
    const passes = results.filter((r) => r.caseId === caseId && r.passed).length;
    return { caseId, passes, reps };
  });
}
