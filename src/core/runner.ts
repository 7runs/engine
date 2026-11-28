import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Adapter, AdapterInput, InvokeResult } from '../adapters/types.js';
import { AdapterError, SuiteValidationError } from '../errors.js';
import { isLlmRubricCheck, runCheck } from './matchers/index.js';
import type { MatchResult, MatcherContext } from './matchers/index.js';
import type { Judge } from './judge.js';
import type { Suite, SuiteCase } from './suite.js';
import type {
  Store,
  ExecutionResult,
  RawRecord,
  RunMeta,
  RunSummary,
  StoredCheck,
} from './store.js';

export const DEFAULT_REPS = 5;
export const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_TIMEOUT_S = 60;
export const MAX_INFRA_RETRIES = 2;

/** Options for a run. Clock and id are injectable for deterministic tests. */
export interface RunOptions {
  reps?: number;
  concurrency?: number;
  timeoutMs?: number;
  /** Keep only cases whose id equals, or whose tags include, this value. */
  filter?: string;
  signal?: AbortSignal;
  beforePrepare?: () => Promise<void>;
  label?: string;
  /** Injectable clock (defaults to the wall clock). */
  now?: () => Date;
  /** Injectable run id (defaults to a timestamp + random suffix). */
  runId?: string;
  /** Injectable monotonic timer for durations (defaults to performance.now). */
  monotonic?: () => number;
  toolVersion?: string;
  /** LLM judge — required when the suite contains llm_rubric checks. */
  judge?: Judge;
}

/** The outcome of a completed, persisted run. */
export interface RunResult {
  meta: RunMeta;
  results: ExecutionResult[];
  dir: string;
}

interface Task {
  index: number;
  testCase: SuiteCase;
  rep: number;
}

/**
 * Execute a suite: every case × N reps, through a bounded concurrency pool,
 * then persist one immutable run record. Infrastructure errors are retried
 * (max {@link MAX_INFRA_RETRIES}); agent wrong answers are never retried.
 */
export async function runSuite(
  suite: Suite,
  suiteDir: string,
  adapter: Adapter,
  store: Store,
  options: RunOptions = {},
): Promise<RunResult> {
  const now = options.now ?? (() => new Date());
  const monotonic = options.monotonic ?? (() => performance.now());
  const reps = options.reps ?? suite.defaults.reps ?? DEFAULT_REPS;
  const concurrency = options.concurrency ?? suite.defaults.concurrency ?? DEFAULT_CONCURRENCY;
  const timeoutMs =
    options.timeoutMs ??
    (suite.defaults.timeout_s !== undefined ? suite.defaults.timeout_s * 1000 : DEFAULT_TIMEOUT_S * 1000);

  const cases = filterCases(suite.cases, options.filter);
  if (cases.length === 0) {
    throw new SuiteValidationError(
      options.filter !== undefined
        ? `no cases matched filter '${options.filter}'`
        : 'suite has no cases to run',
    );
  }

  // Fail fast on missing input files (a config error, not a run result).
  for (const c of cases) {
    const basenames = new Set<string>();
    for (const rel of c.input.files) {
      if (!existsSync(path.resolve(suiteDir, rel))) {
        throw new SuiteValidationError(`case '${c.id}': input file not found: ${rel}`);
      }
      const basename = path.basename(rel);
      if (basenames.has(basename)) {
        throw new SuiteValidationError(
          `case '${c.id}': input files must have unique basenames; duplicate: ${basename}`,
        );
      }
      basenames.add(basename);
    }
  }

  // Fail fast when llm_rubric checks exist but no judge was provided.
  const needsJudge = cases.some((c) => c.checks.some((check) => isLlmRubricCheck(check)));
  if (needsJudge && options.judge === undefined) {
    throw new SuiteValidationError(
      'suite contains llm_rubric checks but no judge was configured',
    );
  }

  await options.beforePrepare?.();
  await adapter.prepare();

  const startedAt = now().toISOString();
  const runStarted = monotonic();
  const runId = options.runId ?? makeRunId(now());

  const tasks: Task[] = [];
  cases.forEach((testCase, ci) => {
    for (let rep = 0; rep < reps; rep++) {
      tasks.push({ index: ci * reps + rep, testCase, rep });
    }
  });

  const results = new Array<ExecutionResult>(tasks.length);
  const raws = new Array<RawRecord>(tasks.length);

  await mapPool(tasks, concurrency, async (task) => {
    options.signal?.throwIfAborted();
    const { execution, raw } = await runOneExecution(
      task,
      suite,
      suiteDir,
      adapter,
      timeoutMs,
      now,
      monotonic,
      options.judge,
      options.signal,
    );
    results[task.index] = execution;
    raws[task.index] = raw;
  });

  options.signal?.throwIfAborted();
  const summary = summarize(cases.length, reps, results);
  const meta: RunMeta = {
    id: runId,
    label: options.label ?? null,
    createdAt: startedAt,
    tool: { name: '7runs', version: options.toolVersion ?? 'unknown' },
    reps,
    concurrency,
    timeoutMs,
    filter: options.filter ?? null,
    suitePath: path.resolve(suiteDir),
    suite,
    caseIds: cases.map((c) => c.id),
    summary,
    durationMs: Math.round(monotonic() - runStarted),
  };

  const dir = store.writeRun(meta, results, raws);
  return { meta, results, dir };
}

async function runOneExecution(
  task: Task,
  suite: Suite,
  suiteDir: string,
  adapter: Adapter,
  timeoutMs: number,
  now: () => Date,
  monotonic: () => number,
  judge?: Judge,
  signal?: AbortSignal,
): Promise<{ execution: ExecutionResult; raw: RawRecord }> {
  const { testCase, rep } = task;
  const sandbox = mkdtempSync(path.join(tmpdir(), '7runs-'));
  const startedAt = now().toISOString();
  const started = monotonic();

  try {
    const basenames: string[] = [];
    for (const rel of testCase.input.files) {
      const base = path.basename(rel);
      copyFileSync(path.resolve(suiteDir, rel), path.join(sandbox, base));
      basenames.push(base);
    }

    const input: AdapterInput = {
      prompt: testCase.input.prompt,
      files: basenames,
      caseId: testCase.id,
      runIndex: rep,
    };
    const { result, infraRetries } = await invokeWithRetry(adapter, input, sandbox, timeoutMs, undefined, undefined, signal);
    const status = result.status;

    const ctx: MatcherContext = { sandbox, caseId: testCase.id };
    const checks: MatchResult[] = [];
    if (status === 'ok') {
      for (const check of testCase.checks) {
        if (isLlmRubricCheck(check)) {
          // judge presence is validated up-front in runSuite.
          const judgment = await (judge as Judge).judgeRubric(
            check.llm_rubric,
            testCase.input.prompt,
            result.output,
            signal,
          );
          checks.push({
            matcher: 'llm_rubric',
            passed: judgment.verdict === 'pass',
            ...(judgment.verdict === 'pass'
              ? {}
              : {
                  message:
                    judgment.verdict === 'disputed'
                      ? 'judges disagreed — result is disputed (counted as fail)'
                      : (judgment.judgments[0].reasoning || 'judge verdict: fail'),
                }),
            details: judgment,
          });
        } else {
          checks.push(runCheck(check, result.output, ctx));
        }
      }
    }

    // The agent's "positive" verdict for precision/recall (per-suite matcher).
    const positive =
      suite.positive_when !== undefined
        ? status === 'ok' && runCheck(suite.positive_when, result.output, ctx).passed
        : undefined;

    const evaluationDurationMs = Math.round(monotonic() - started);
    const durationMs = result.durationMs ?? evaluationDurationMs;
    const timedOut = Boolean(result.timedOut ?? status === 'timeout');
    const passed = status === 'ok' && checks.every((c) => c.passed);

    const storedChecks: StoredCheck[] = checks.map((c) => {
      const judgment =
        c.matcher === 'llm_rubric'
          ? (c.details as { verdict: 'pass' | 'fail' | 'disputed'; transport: 'messages' | 'claude-agent' })
          : undefined;
      return {
        matcher: c.matcher,
        passed: c.passed,
        ...(c.message !== undefined ? { message: c.message } : {}),
        ...(judgment !== undefined ? { verdict: judgment.verdict, transport: judgment.transport } : {}),
      };
    });

    const execution: ExecutionResult = {
      caseId: testCase.id,
      rep,
      passed,
      status,
      ...(result.error !== undefined ? { error: result.error } : {}),
      timedOut,
      exitCode: result.exitCode ?? null,
      durationMs,
      infraRetries,
      checks: storedChecks,
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      ...(positive !== undefined ? { positive } : {}),
    };

    const raw: RawRecord = {
      caseId: testCase.id,
      rep,
      prompt: testCase.input.prompt,
      files: basenames,
      output: result.output,
      status,
      ...(result.error !== undefined ? { error: result.error } : {}),
      exitCode: result.exitCode ?? null,
      timedOut,
      infraRetries,
      startedAt,
      durationMs,
      evaluationDurationMs,
      checks,
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      ...(result.trace !== undefined ? { trace: result.trace } : {}),
      ...(result.raw !== undefined || result.transcript !== undefined
        ? { transcript: result.raw ?? result.transcript }
        : {}),
    };

    return { execution, raw };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

/**
 * Invoke the adapter, retrying ONLY infrastructure failures up to
 * {@link MAX_INFRA_RETRIES} with linear backoff. A persistent infra error
 * propagates and aborts the whole run — a partial run is never recorded.
 */
export async function invokeWithRetry(
  adapter: Adapter,
  input: AdapterInput,
  sandbox: string,
  timeoutMs: number,
  maxRetries: number = MAX_INFRA_RETRIES,
  sleep: (ms: number) => Promise<void> = defaultSleep,
  signal?: AbortSignal,
): Promise<{ result: InvokeResult; infraRetries: number }> {
  let attempt = 0;
  for (;;) {
    try {
      signal?.throwIfAborted();
      const result = await adapter.invoke(input, { sandbox, timeoutMs, ...(signal ? {signal} : {}) });
      signal?.throwIfAborted();
      if (result.status === 'infra_error') {
        if (attempt < maxRetries) {
          attempt++;
          await sleep(attempt * 250);
          continue;
        }
        throw new AdapterError(result.error?.message ?? 'infrastructure retries exhausted');
      }
      return { result, infraRetries: attempt };
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof AdapterError && attempt < maxRetries) {
        attempt++;
        await sleep(attempt * 250);
        continue;
      }
      throw err;
    }
  }
}

function filterCases(cases: SuiteCase[], filter?: string): SuiteCase[] {
  if (filter === undefined) {
    return cases;
  }
  return cases.filter((c) => c.id === filter || c.tags.includes(filter));
}

function summarize(cases: number, reps: number, results: ExecutionResult[]): RunSummary {
  const passExecutions = results.filter((r) => r.passed).length;
  return {
    cases,
    reps,
    executions: results.length,
    passExecutions,
    failExecutions: results.length - passExecutions,
  };
}

/** A sortable, human-readable, collision-resistant run id. */
export function makeRunId(date: Date): string {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${iso}-${suffix}`;
}

/** Bounded-concurrency map. Aborts remaining work on the first thrown error. */
export async function mapPool<I>(
  items: I[],
  concurrency: number,
  worker: (item: I, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let aborted = false;
  const width = Math.max(1, Math.min(concurrency, items.length));

  async function runWorker(): Promise<void> {
    while (!aborted) {
      const i = next++;
      if (i >= items.length) {
        return;
      }
      const item = items[i];
      if (item === undefined) {
        return;
      }
      try {
        await worker(item, i);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  }

  await Promise.all(Array.from({ length: width }, () => runWorker()));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
