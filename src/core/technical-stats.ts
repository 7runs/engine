export const TECHNICAL_STATS_PATH = '/api/technical-stats/v1';
export const TECHNICAL_STATS_URL = 'https://7runs.dev' + TECHNICAL_STATS_PATH;

const platforms = ['macos', 'linux', 'windows', 'other'] as const;
const adapters = ['unknown', 'claude-agent', 'command', 'http', 'shell'] as const;
const stages = ['setup', 'evaluation'] as const;
const outcomes = ['completed', 'invalid_config', 'invalid_suite', 'usage_error', 'adapter_error', 'judge_error', 'other_error'] as const;
const durations = ['under_1s', '1_to_10s', '10_to_60s', '60s_or_more'] as const;
export const TECHNICAL_STATS_FIELDS = ['version', 'platform', 'adapter', 'stage', 'outcome', 'duration'] as const;

export type TechnicalStats = {
  version: string;
  platform: typeof platforms[number];
  adapter: typeof adapters[number];
  stage: typeof stages[number];
  outcome: typeof outcomes[number];
  duration: typeof durations[number];
};

export function isTechnicalStats(value: unknown): value is TechnicalStats {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  return Object.keys(fields).length === TECHNICAL_STATS_FIELDS.length &&
    TECHNICAL_STATS_FIELDS.every(key => Object.hasOwn(fields, key)) &&
    typeof fields.version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(fields.version) &&
    includes(platforms, fields.platform) && includes(adapters, fields.adapter) &&
    includes(stages, fields.stage) && includes(outcomes, fields.outcome) && includes(durations, fields.duration);
}

function includes(values: readonly string[], value: unknown): boolean {
  return typeof value === 'string' && values.includes(value);
}
