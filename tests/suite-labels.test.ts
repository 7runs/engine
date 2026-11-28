import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadSuite, parseSuite } from '../src/core/suite.js';
import { SuiteValidationError } from '../src/errors.js';

const suiteFile = fileURLToPath(new URL('./fixtures/orders/suite.yaml', import.meta.url));

describe('labeled orders with a rubric check', () => {
  it('loads a suite with a Claude agent, defaults, labels, and deterministic positive matcher', () => {
    const { suite } = loadSuite(suiteFile);
    expect(suite.name).toBe('order-fulfillment');
    expect(suite.adapter).toEqual({ type: 'claude-agent', agent: 'tests/fixtures/orders/agent.md' });
    expect(suite.defaults.reps).toBe(7);
    expect(suite.defaults.timeout_s).toBe(180);
    expect(suite.positive_when).toEqual({ regex: 'METHOD:\\s*DELIVERY' });
    expect(suite.cases[0]?.label).toBe('positive');
    expect(suite.cases[0]?.checks[1]).toHaveProperty('llm_rubric');
    expect(suite.cases[1]?.label).toBe('negative');
  });
});

describe('suite labels and model configuration', () => {
  const base = {
    name: 's',
    adapter: { type: 'shell', command: 'node' },
    cases: [{ id: 'c', input: { prompt: 'p' }, checks: [{ contains: 'x' }] }],
  };

  it('accepts a judge_model default', () => {
    const suite = parseSuite({ ...base, defaults: { judge_model: 'claude-opus-4-8' } });
    expect(suite.defaults.judge_model).toBe('claude-opus-4-8');
  });

  it('accepts a judge_transport default', () => {
    const suite = parseSuite({ ...base, defaults: { judge_transport: 'claude-agent' } });
    expect(suite.defaults.judge_transport).toBe('claude-agent');
  });

  it('rejects an unknown judge_transport', () => {
    expect(() => parseSuite({ ...base, defaults: { judge_transport: 'smoke-signal' } })).toThrow(
      SuiteValidationError,
    );
  });

  it('accepts llm_rubric checks', () => {
    const suite = parseSuite({
      ...base,
      cases: [{ id: 'c', input: { prompt: 'p' }, checks: [{ llm_rubric: 'is polite' }] }],
    });
    expect(suite.cases[0]?.checks[0]).toEqual({ llm_rubric: 'is polite' });
  });

  it('rejects llm_rubric as positive_when (must be deterministic)', () => {
    expect(() => parseSuite({ ...base, positive_when: { llm_rubric: 'positive' } })).toThrow(
      SuiteValidationError,
    );
  });

  it('accepts claude-agent adapter with model and max_turns', () => {
    const suite = parseSuite({
      ...base,
      adapter: { type: 'claude-agent', agent: 'a.md', model: 'claude-sonnet-5', max_turns: 10 },
    });
    expect(suite.adapter.type).toBe('claude-agent');
  });

  it('still rejects unknown adapter types', () => {
    expect(() => parseSuite({ ...base, adapter: { type: 'langchain', agent: 'x' } })).toThrow(
      SuiteValidationError,
    );
  });

  it('rejects unknown keys on the claude-agent adapter', () => {
    expect(() =>
      parseSuite({ ...base, adapter: { type: 'claude-agent', agent: 'a.md', api_key: 'fixture-value' } }),
    ).toThrow(SuiteValidationError);
  });
});
