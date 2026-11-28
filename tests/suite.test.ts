import { describe, expect, it } from 'vitest';
import { parseSuite } from '../src/core/suite.js';
import { SuiteValidationError } from '../src/errors.js';

const validSuite = {
  name: 'demo',
  adapter: { type: 'shell', command: 'node' },
  cases: [
    {
      id: 'c1',
      input: { prompt: 'hi' },
      checks: [{ contains: 'ok' }],
    },
  ],
};

describe('parseSuite', () => {
  it('validates a minimal suite and applies defaults', () => {
    const suite = parseSuite(validSuite);
    expect(suite.name).toBe('demo');
    expect(suite.adapter.type).toBe('shell');
    // defaults filled
    expect(suite.adapter.type === 'shell' && suite.adapter.prompt_via).toBe('stdin');
    expect(suite.cases[0]?.tags).toEqual([]);
    expect(suite.defaults).toEqual({});
  });

  it('rejects a missing name', () => {
    expect(() => parseSuite({ ...validSuite, name: undefined })).toThrow(SuiteValidationError);
  });

  it('rejects an empty cases list', () => {
    expect(() => parseSuite({ ...validSuite, cases: [] })).toThrow(SuiteValidationError);
  });

  it('rejects duplicate case ids', () => {
    const dup = { ...validSuite, cases: [validSuite.cases[0], validSuite.cases[0]] };
    expect(() => parseSuite(dup)).toThrow(/duplicate case id/);
  });

  it('rejects an unknown matcher key', () => {
    const s = {
      ...validSuite,
      cases: [{ id: 'c1', input: { prompt: 'hi' }, checks: [{ fuzzy_match: 'is correct' }] }],
    };
    expect(() => parseSuite(s)).toThrow(SuiteValidationError);
  });

  it('rejects an unknown adapter type', () => {
    const s = { ...validSuite, adapter: { type: 'langchain', agent: 'x.md' } };
    expect(() => parseSuite(s)).toThrow(SuiteValidationError);
  });

  it('accepts a command adapter and applies safe protocol defaults', () => {
    const suite = parseSuite({
      ...validSuite,
      adapter: { type: 'command', command: ['python', 'agent.py'], env_passthrough: ['PATH'] },
    });
    expect(suite.adapter).toMatchObject({
      type: 'command',
      input_format: 'text',
      output_format: 'text',
      max_output_bytes: 1_048_576,
    });
  });

  it('accepts an HTTP adapter and applies request/response defaults', () => {
    const suite = parseSuite({
      ...validSuite,
      adapter: { type: 'http', url: 'https://agent.example.test/invoke' },
    });
    expect(suite.adapter).toMatchObject({
      type: 'http',
      method: 'POST',
      response_format: 'json',
      response_path: 'output',
      usage_path: 'usage',
    });
  });

  it('rejects bodyless HTTP methods so prompts are never silently dropped', () => {
    expect(() =>
      parseSuite({
        ...validSuite,
        adapter: { type: 'http', url: 'https://agent.example.test/invoke', method: 'GET' },
      }),
    ).toThrow(SuiteValidationError);
  });

  it('rejects unknown top-level keys (typo protection)', () => {
    expect(() => parseSuite({ ...validSuite, positive_whenn: { regex: 'x' } })).toThrow(
      SuiteValidationError,
    );
  });

  it('accepts labels and tags', () => {
    const s = {
      ...validSuite,
      cases: [
        { id: 'c1', label: 'positive', tags: ['a', 'b'], input: { prompt: 'hi' }, checks: [{ contains: 'ok' }] },
      ],
    };
    const parsed = parseSuite(s);
    expect(parsed.cases[0]?.label).toBe('positive');
    expect(parsed.cases[0]?.tags).toEqual(['a', 'b']);
  });
});
