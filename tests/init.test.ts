import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scaffold, EXAMPLE_SUITE_FILENAME } from '../src/cli/init.js';
import { loadConfig, CONFIG_FILENAME } from '../src/core/config.js';
import { loadSuite } from '../src/core/suite.js';
import { runSuite } from '../src/core/runner.js';
import { createAdapter } from '../src/adapters/index.js';
import { Store } from '../src/core/store.js';
import { buildReport, renderJsonReport } from '../src/report/json.js';
import { renderHtmlReport } from '../src/report/html.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), '7runs-init-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('7runs init scaffold', () => {
  it('creates 7runs.yaml, the example suite, and .7runs/', () => {
    const outcome = scaffold(dir);
    expect(outcome.created).toEqual([CONFIG_FILENAME, EXAMPLE_SUITE_FILENAME, '.7runs/']);
    expect(outcome.skipped).toEqual([]);
    expect(existsSync(path.join(dir, '.7runs', 'runs'))).toBe(true);
  });

  it('scaffolded 7runs.yaml validates against the config schema', () => {
    scaffold(dir);
    const config = loadConfig(dir);
    expect(config.judge?.model).toBe('claude-sonnet-5');
    expect(config.prices['claude-sonnet-5']).toEqual({ input_per_mtok: 3, output_per_mtok: 15 });
    expect(config.defaults?.reps).toBe(5);
  });

  it('scaffolded example suite validates against the suite schema', () => {
    scaffold(dir);
    const { suite } = loadSuite(path.join(dir, EXAMPLE_SUITE_FILENAME));
    expect(suite.name).toBe('example-suite');
    expect(suite.cases).toHaveLength(2);
  });

  it('is idempotent: a second init skips everything and changes nothing', () => {
    scaffold(dir);
    const before = readFileSync(path.join(dir, CONFIG_FILENAME), 'utf8');
    const second = scaffold(dir);
    expect(second.created).toEqual([]);
    expect(second.skipped).toEqual([CONFIG_FILENAME, EXAMPLE_SUITE_FILENAME, '.7runs/']);
    expect(readFileSync(path.join(dir, CONFIG_FILENAME), 'utf8')).toBe(before);
  });

  it('zero → report: the scaffolded suite runs and reports offline', async () => {
    scaffold(dir);
    const { suite, suiteDir } = loadSuite(path.join(dir, EXAMPLE_SUITE_FILENAME));
    const store = new Store(path.join(dir, '.7runs'));
    const { meta, results } = await runSuite(suite, suiteDir, createAdapter(suite.adapter), store, {
      reps: 2,
      concurrency: 2,
      runId: 'init-e2e',
    });
    expect(meta.summary.executions).toBe(4);
    expect(meta.summary.passExecutions).toBe(4); // the example agent passes its own checks

    const report = buildReport(meta, results, loadConfig(dir).prices);
    const { htmlPath } = store.writeReport('init-e2e', renderJsonReport(report), renderHtmlReport(report));
    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('95% CI');
    expect(html).toContain('example-suite');
  });
});
