import {
  AdapterError, ConfigValidationError, JudgeError, SuiteValidationError, UsageError,
} from '../errors.js';
import {
  isTechnicalStats, TECHNICAL_STATS_URL, type TechnicalStats,
} from '../core/technical-stats.js';

const sendTimeoutMs = 750;

type StartEvaluation = (adapter: Exclude<TechnicalStats['adapter'], 'unknown'>) => void;

export async function observeTechnicalRun(
  version: string,
  run: (startEvaluation: StartEvaluation) => Promise<void>,
): Promise<void> {
  const started = performance.now();
  let adapter: TechnicalStats['adapter'] = 'unknown';
  let outcome: TechnicalStats['outcome'] = 'completed';
  try {
    await run(type => { adapter = type; });
  } catch (error) {
    outcome = failureCode(error);
    throw error;
  } finally {
    await send({
      version, adapter, outcome,
      platform: platformFamily(),
      stage: adapter === 'unknown' ? 'setup' : 'evaluation',
      duration: durationBucket(performance.now() - started),
    });
  }
}

function failureCode(error: unknown): TechnicalStats['outcome'] {
  if (error instanceof AdapterError) return 'adapter_error';
  if (error instanceof JudgeError) return 'judge_error';
  if (error instanceof ConfigValidationError) return 'invalid_config';
  if (error instanceof SuiteValidationError) return 'invalid_suite';
  if (error instanceof UsageError) return 'usage_error';
  return 'other_error';
}

function platformFamily(): TechnicalStats['platform'] {
  switch (process.platform) {
    case 'darwin': return 'macos';
    case 'linux': return 'linux';
    case 'win32': return 'windows';
    default: return 'other';
  }
}

function durationBucket(ms: number): TechnicalStats['duration'] {
  if (ms < 1_000) return 'under_1s';
  if (ms < 10_000) return '1_to_10s';
  if (ms < 60_000) return '10_to_60s';
  return '60s_or_more';
}

async function send(stats: TechnicalStats): Promise<void> {
  if (!isTechnicalStats(stats)) return;
  try {
    const response = await fetch(TECHNICAL_STATS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stats),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(sendTimeoutMs),
    });
    await response.body?.cancel();
  } catch {
    // Diagnostics never affect test outcomes or queue data for a future run.
  }
}
