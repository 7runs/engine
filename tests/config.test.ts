import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, CONFIG_FILENAME } from '../src/core/config.js';
import { ConfigValidationError } from '../src/errors.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), '7runs-cfg-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writeConfig(text: string): void {
  writeFileSync(path.join(dir, CONFIG_FILENAME), text, 'utf8');
}

describe('loadConfig', () => {
  it('returns the empty config when 7runs.yaml is absent', () => {
    expect(loadConfig(dir)).toEqual({ prices: {} });
  });

  it('returns the empty config for an empty file', () => {
    writeConfig('');
    expect(loadConfig(dir)).toEqual({ prices: {} });
  });

  it('parses a full config', () => {
    writeConfig(
      [
        'judge:',
        '  model: claude-sonnet-5',
        'prices:',
        '  claude-sonnet-5:',
        '    input_per_mtok: 3',
        '    output_per_mtok: 15',
        'defaults:',
        '  reps: 7',
        '  concurrency: 2',
        '  timeout_s: 120',
      ].join('\n'),
    );
    const config = loadConfig(dir);
    expect(config.judge?.model).toBe('claude-sonnet-5');
    expect(config.prices['claude-sonnet-5']).toEqual({ input_per_mtok: 3, output_per_mtok: 15 });
    expect(config.defaults).toEqual({ reps: 7, concurrency: 2, timeout_s: 120 });
  });

  it('rejects invalid YAML', () => {
    writeConfig('prices: [unclosed');
    expect(() => loadConfig(dir)).toThrow(ConfigValidationError);
  });

  it('rejects unknown keys (typo protection)', () => {
    writeConfig('pricess:\n  m: {input_per_mtok: 1, output_per_mtok: 2}\n');
    expect(() => loadConfig(dir)).toThrow(ConfigValidationError);
  });

  it('rejects negative prices', () => {
    writeConfig('prices:\n  m:\n    input_per_mtok: -1\n    output_per_mtok: 2\n');
    expect(() => loadConfig(dir)).toThrow(ConfigValidationError);
  });

  it('rejects an api key in the config file by schema strictness', () => {
    writeConfig('api_key: fixture-value\n');
    expect(() => loadConfig(dir)).toThrow(ConfigValidationError);
  });

  it('accepts a judge transport', () => {
    writeConfig('judge:\n  model: claude-sonnet-5\n  transport: claude-agent\n');
    const config = loadConfig(dir);
    expect(config.judge?.transport).toBe('claude-agent');
  });

  it('rejects an unknown judge transport', () => {
    writeConfig('judge:\n  transport: carrier-pigeon\n');
    expect(() => loadConfig(dir)).toThrow(ConfigValidationError);
  });
});
