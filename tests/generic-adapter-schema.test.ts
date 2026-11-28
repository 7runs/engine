import { describe, expect, it } from 'vitest';
import { parseSuite } from '../src/core/suite.js';
import { SuiteValidationError } from '../src/errors.js';

const withAdapter = (adapter: unknown): unknown => ({
  name: 's',
  adapter,
  cases: [{ id: 'c', input: { prompt: 'x' }, checks: [{ contains: 'y' }] }],
});

describe('suite schema — command adapter', () => {
  it('validates and applies defaults', () => {
    const s = parseSuite(withAdapter({ type: 'command', command: ['python', 'agent.py'] }));
    expect(s.adapter.type).toBe('command');
    if (s.adapter.type === 'command') {
      expect(s.adapter.command).toEqual(['python', 'agent.py']);
      expect(s.adapter.env_passthrough).toEqual([]); // default
    }
  });

  it('rejects an empty command array', () => {
    expect(() => parseSuite(withAdapter({ type: 'command', command: [] }))).toThrow(
      SuiteValidationError,
    );
  });

  it('rejects unknown keys (typos fail loudly)', () => {
    expect(() =>
      parseSuite(withAdapter({ type: 'command', command: ['x'], shell: true })),
    ).toThrow(SuiteValidationError);
  });
});

describe('suite schema — http adapter', () => {
  it('validates and applies defaults', () => {
    const s = parseSuite(withAdapter({ type: 'http', url: 'https://api.example.com/agent' }));
    expect(s.adapter.type).toBe('http');
    if (s.adapter.type === 'http') {
      expect(s.adapter.method).toBe('POST'); // default
      expect(s.adapter.response_path).toBe('output'); // default
      expect(s.adapter.retry_statuses).toEqual([]); // default
    }
  });

  it('accepts headers, a custom method, response_path and retry_statuses', () => {
    const s = parseSuite(
      withAdapter({
        type: 'http',
        url: 'https://api.example.com/agent',
        method: 'PUT',
        headers: { Authorization: 'Bearer ${TOK}' },
        response_path: 'data.output',
        retry_statuses: [502, 503, 504],
      }),
    );
    if (s.adapter.type === 'http') {
      expect(s.adapter.method).toBe('PUT');
      expect(s.adapter.retry_statuses).toEqual([502, 503, 504]);
    }
  });

  it('rejects an invalid url', () => {
    expect(() => parseSuite(withAdapter({ type: 'http', url: 'not-a-url' }))).toThrow(
      SuiteValidationError,
    );
  });

  it('rejects an invalid HTTP method', () => {
    expect(() =>
      parseSuite(withAdapter({ type: 'http', url: 'https://x.example', method: 'FETCH' })),
    ).toThrow(SuiteValidationError);
  });
});
