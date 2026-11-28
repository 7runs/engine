import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * End-to-end CLI tests (through the real argv surface, offline shell
 * adapter only): `compare` exit codes and `run --ci --baseline` turning the
 * build red when the agent is deliberately worsened.
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'src', 'index.ts');
const LOCAL_STATS = path.join(REPO, 'tests', 'fixtures', 'local-stats.mjs');

let dir: string;
let store: string;

// A "good agent" (always answers OK) and a deliberately worsened one
// (same case ids, always answers WRONG) — the offline stand-in for a
// worsened prompt.
const GOOD_SUITE = `
name: ci-demo
adapter:
  type: shell
  command: node
  args: ["-e", "process.stdout.write('OK')"]
cases:
  - id: answers-ok
    input: { prompt: "say ok" }
    checks:
      - equals: "OK"
`;

const WORSENED_SUITE = `
name: ci-demo
adapter:
  type: shell
  command: node
  args: ["-e", "process.stdout.write('WRONG')"]
cases:
  - id: answers-ok
    input: { prompt: "say ok" }
    checks:
      - equals: "OK"
`;

async function cli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await execa(process.execPath, ['--import', 'tsx', '--import', LOCAL_STATS, CLI, ...args],
    { cwd: REPO, reject: false, env: { SEVENRUNS_TEST_PROFILE: dir } });
  return {
    exitCode: result.exitCode ?? -1,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
  };
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), '7runs-ci-'));
  store = path.join(dir, 'store');
  writeFileSync(path.join(dir, 'good.yaml'), GOOD_SUITE, 'utf8');
  writeFileSync(path.join(dir, 'worse.yaml'), WORSENED_SUITE, 'utf8');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('CI detects a regression against a baseline', () => {
  let baselineId: string;

  it('baseline run passes (exit 0)', async () => {
    const r = await cli(['run', path.join(dir, 'good.yaml'), '--reps', '3', '--label', 'baseline', '--out', store, '--quiet']);
    expect(r.exitCode).toBe(0);
    baselineId = r.stdout.trim();
    expect(baselineId.length).toBeGreaterThan(0);
  }, 60_000);

  it('worsened agent under --ci --baseline exits 1 and reports the regression', async () => {
    const r = await cli(['run', path.join(dir, 'worse.yaml'), '--reps', '3', '--label', 'worsened', '--ci', '--baseline', baselineId, '--out', store]);
    expect(r.exitCode).toBe(1); // red build
    expect(r.stdout).toContain('REGRESSED');
    expect(r.stdout).toContain('regressions found');
  }, 60_000);

  it('unchanged agent under --ci --baseline stays green (exit 0)', async () => {
    const r = await cli(['run', path.join(dir, 'good.yaml'), '--reps', '3', '--ci', '--baseline', baselineId, '--out', store]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('no regressions');
  }, 60_000);

  it('compare command: baseline vs worsened run exits 1 with verdict counts', async () => {
    // Recreate the worsened run to have a deterministic latest candidate.
    const worse = await cli(['run', path.join(dir, 'worse.yaml'), '--reps', '3', '--out', store, '--quiet']);
    expect(worse.exitCode).toBe(0); // a completed run is exit 0 — red comes from compare/--ci
    const r = await cli(['compare', baselineId, worse.stdout.trim(), '--out', store]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('1 regressed');
  }, 60_000);

  it('compare --json emits the full comparison document', async () => {
    const r = await cli(['--json', 'compare', baselineId, 'latest', '--out', store]);
    expect(r.exitCode).toBe(1);
    const doc = JSON.parse(r.stdout) as { counts: { regressed: number }; hasRegressions: boolean };
    expect(doc.hasRegressions).toBe(true);
    expect(doc.counts.regressed).toBe(1);
  }, 60_000);

  it('usage errors: --ci without --baseline, and unknown baseline → exit 2', async () => {
    const noBaseline = await cli(['run', path.join(dir, 'good.yaml'), '--ci', '--out', store]);
    expect(noBaseline.exitCode).toBe(2);
    const badBaseline = await cli(['run', path.join(dir, 'good.yaml'), '--ci', '--baseline', 'nope', '--out', store]);
    expect(badBaseline.exitCode).toBe(2);
    const compareMissing = await cli(['compare', 'nope-a', 'nope-b', '--out', store]);
    expect(compareMissing.exitCode).toBe(2);
  }, 60_000);
});
