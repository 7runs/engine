import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCheck } from '../src/core/matchers/index.js';
import type { CheckConfig } from '../src/core/matchers/schema.js';
import { getPath, tokenizePath } from '../src/core/matchers/jsonpath.js';

const ctx = { sandbox: '/nonexistent', caseId: 'c1' };

function check(cfg: CheckConfig, output: string, c = ctx) {
  return runCheck(cfg, output, c);
}

describe('equals', () => {
  it('passes on exact match', () => {
    expect(check({ equals: 'hello' }, 'hello').passed).toBe(true);
  });
  it('fails on any difference (incl. trailing whitespace)', () => {
    expect(check({ equals: 'hello' }, 'hello ').passed).toBe(false);
    expect(check({ equals: 'hello' }, 'HELLO').passed).toBe(false);
  });
});

describe('contains / not_contains', () => {
  it('contains', () => {
    expect(check({ contains: 'ell' }, 'hello').passed).toBe(true);
    expect(check({ contains: 'xyz' }, 'hello').passed).toBe(false);
  });
  it('not_contains', () => {
    expect(check({ not_contains: 'xyz' }, 'hello').passed).toBe(true);
    expect(check({ not_contains: 'ell' }, 'hello').passed).toBe(false);
  });
});

describe('regex', () => {
  it('matches string form', () => {
    expect(check({ regex: 'METHOD:\\s*DELIVERY' }, 'METHOD:  DELIVERY').passed).toBe(true);
  });
  it('respects flags in object form', () => {
    expect(check({ regex: { pattern: '^abc$', flags: 'im' } }, 'x\nABC\ny').passed).toBe(true);
    expect(check({ regex: { pattern: '^abc$' } }, 'x\nABC\ny').passed).toBe(false);
  });
  it('fails (not throws) on invalid pattern', () => {
    const r = check({ regex: '(' }, 'anything');
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/invalid regular expression/);
  });
});

describe('json_schema', () => {
  const schema = {
    type: 'object',
    required: ['status', 'score'],
    properties: { status: { type: 'string' }, score: { type: 'number' } },
  };
  it('passes valid JSON', () => {
    expect(check({ json_schema: schema }, '{"status":"ok","score":7}').passed).toBe(true);
  });
  it('fails invalid JSON structure', () => {
    const r = check({ json_schema: schema }, '{"status":"ok"}');
    expect(r.passed).toBe(false);
    expect(r.details).toBeTruthy();
  });
  it('fails when output is not JSON', () => {
    const r = check({ json_schema: schema }, 'not json');
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/not valid JSON/);
  });
});

describe('json_path_equals', () => {
  const out = '{"a":{"b":[10,20,{"c":"deep"}]},"n":null}';
  it('matches nested value', () => {
    expect(check({ json_path_equals: { path: 'a.b[2].c', value: 'deep' } }, out).passed).toBe(true);
  });
  it('matches array index number', () => {
    expect(check({ json_path_equals: { path: 'a.b[1]', value: 20 } }, out).passed).toBe(true);
  });
  it('matches null value', () => {
    expect(check({ json_path_equals: { path: 'n', value: null } }, out).passed).toBe(true);
  });
  it('fails on wrong value', () => {
    expect(check({ json_path_equals: { path: 'a.b[0]', value: 999 } }, out).passed).toBe(false);
  });
  it('fails on missing path', () => {
    const r = check({ json_path_equals: { path: 'a.z', value: 1 } }, out);
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/no value found/);
  });
});

describe('jsonpath helper', () => {
  it('tokenizes dotted and bracket forms', () => {
    expect(tokenizePath('$.a.b[0]["k.k"]')).toEqual(['a', 'b', '0', 'k.k']);
    expect(tokenizePath("a['x'].y")).toEqual(['a', 'x', 'y']);
  });
  it('reports not found for primitives descent', () => {
    expect(getPath({ a: 1 }, 'a.b').found).toBe(false);
    expect(getPath([1, 2], '5').found).toBe(false);
  });
});

describe('file_exists', () => {
  let sandbox: string;
  beforeAll(() => {
    sandbox = mkdtempSync(path.join(tmpdir(), '7runs-test-'));
    writeFileSync(path.join(sandbox, 'report.txt'), 'ok');
  });
  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  it('passes when file exists in sandbox', () => {
    expect(check({ file_exists: 'report.txt' }, '', { sandbox, caseId: 'c' }).passed).toBe(true);
  });
  it('fails when file is absent', () => {
    expect(check({ file_exists: 'missing.txt' }, '', { sandbox, caseId: 'c' }).passed).toBe(false);
  });
  it('rejects paths that escape the sandbox', () => {
    const r = check({ file_exists: '../report.txt' }, '', { sandbox, caseId: 'c' });
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/escapes the sandbox/);
  });
});
