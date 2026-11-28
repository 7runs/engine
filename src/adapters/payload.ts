import type { TokenUsage } from './types.js';
import { SuiteValidationError } from '../errors.js';

/** Resolve a dot/index path such as `data.output` or `choices.0.message.content`. */
export function getByPath(value: unknown, dotPath: string): unknown {
  let current = value;
  for (const segment of dotPath.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Extract provider-neutral token usage from common API field names. */
export function extractTokenUsage(
  payload: unknown,
  usagePath: string,
  modelPath: string | undefined,
  source: string,
): TokenUsage | undefined {
  const candidate = getByPath(payload, usagePath);
  if (candidate === undefined || candidate === null) return undefined;
  if (typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new SuiteValidationError(`${source}: usage_path '${usagePath}' must resolve to an object`);
  }

  const usage = candidate as Record<string, unknown>;
  const input = readTokenCount(usage, ['input_tokens', 'prompt_tokens', 'inputTokens'], source);
  const output = readTokenCount(
    usage,
    ['output_tokens', 'completion_tokens', 'outputTokens'],
    source,
  );
  const embeddedModel = usage.model;
  const externalModel = modelPath === undefined ? undefined : getByPath(payload, modelPath);
  const modelValue = embeddedModel ?? externalModel;
  if (modelValue !== undefined && typeof modelValue !== 'string') {
    throw new SuiteValidationError(`${source}: model usage value must be a string`);
  }

  if (input === undefined && output === undefined && modelValue === undefined) return undefined;
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
    ...(typeof modelValue === 'string' ? { model: modelValue } : {}),
  };
}

export function describeShape(value: unknown): string {
  if (Array.isArray(value)) return `array[${value.length}]`;
  if (value !== null && typeof value === 'object') {
    return `{ ${Object.keys(value as Record<string, unknown>).join(', ')} }`;
  }
  return typeof value;
}

function readTokenCount(
  usage: Record<string, unknown>,
  names: readonly string[],
  source: string,
): number | undefined {
  for (const name of names) {
    const value = usage[name];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || typeof value !== 'number' || value < 0) {
      throw new SuiteValidationError(`${source}: usage.${name} must be a non-negative number`);
    }
    return value;
  }
  return undefined;
}
