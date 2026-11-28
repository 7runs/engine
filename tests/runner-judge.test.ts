import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSuite } from '../src/core/runner.js';
import { parseSuite } from '../src/core/suite.js';
import { Judge } from '../src/core/judge.js';
import type { JudgeTransport } from '../src/core/judge.js';
import { Store } from '../src/core/store.js';
import { createAdapter } from '../src/adapters/index.js';
import { buildReport } from '../src/report/json.js';
import { renderHtmlReport } from '../src/report/html.js';
import { SuiteValidationError } from '../src/errors.js';

const fixedNow = () => new Date('2026-07-17T00:00:00.000Z');

let storeRoot: string;
let store: Store;
beforeEach(() => {
  storeRoot = mkdtempSync(path.join(tmpdir(), '7runs-judge-'));
  store = new Store(storeRoot);
});
afterEach(() => rmSync(storeRoot, { recursive: true, force: true }));

// Deterministic inline agent: says DELIVERY when the prompt mentions "deliver".
const verdictAgentArgs = [
  '-e',
  'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(d.includes("deliver")?"METHOD: DELIVERY":"METHOD: PICKUP"))',
];

function constantJudge(responses: string[]): Judge {
  let i = 0;
  const transport: JudgeTransport = async () => {
    const r = responses[i % responses.length];
    i++;
    return r as string;
  };
  return new Judge(transport, 'fake-judge-model');
}

const PASS = 'VERDICT: PASS\nREASON: satisfies rubric.';
const FAIL = 'VERDICT: FAIL\nREASON: does not satisfy rubric.';

describe('runner + llm_rubric via injected judge', () => {
  const rubricSuite = () =>
    parseSuite({
      name: 'rubric-suite',
      adapter: { type: 'shell', command: 'node', args: verdictAgentArgs },
      cases: [
        {
          id: 'c1',
          input: { prompt: 'Please deliver the order.' },
          checks: [{ contains: 'DELIVERY' }, { llm_rubric: 'Identifies the order as a delivery.' }],
        },
      ],
    });

  it('agreeing judges → llm_rubric passes; verdict + audit trail stored', async () => {
    const suite = rubricSuite();
    const { results, dir } = await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 2,
      concurrency: 1,
      runId: 'jr-pass',
      now: fixedNow,
      judge: constantJudge([PASS]),
    });
    expect(results.every((r) => r.passed)).toBe(true);
    const rubric = results[0]?.checks.find((c) => c.matcher === 'llm_rubric');
    expect(rubric?.verdict).toBe('pass');
    // Judge transport recorded in the run record; default = messages.
    expect(rubric?.transport).toBe('messages');

    // Raw record carries the full judge transcript (model, prompt, both raw outputs).
    const raw = store.readMeta('jr-pass') && dir; // dir exists
    expect(raw).toBeTruthy();
    const rawRecord = JSON.parse(
      (await import('node:fs')).readFileSync(path.join(dir, 'raw', 'c1', '0.json'), 'utf8'),
    ) as { checks: Array<{ matcher: string; details?: { model: string; judgments: unknown[]; prompt: string } }> };
    const rubricRaw = rawRecord.checks.find((c) => c.matcher === 'llm_rubric');
    expect(rubricRaw?.details?.model).toBe('fake-judge-model');
    expect(rubricRaw?.details?.judgments).toHaveLength(2);
    expect(rubricRaw?.details?.prompt).toContain('Identifies the order as a delivery.');
  });

  it('disagreeing judges → disputed: counted as FAIL for pass_rate, listed separately', async () => {
    const suite = rubricSuite();
    const { results } = await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 1,
      concurrency: 1,
      runId: 'jr-disputed',
      now: fixedNow,
      judge: constantJudge([PASS, FAIL]), // alternating → always disagree
    });
    const execution = results[0];
    expect(execution?.passed).toBe(false); // disputed counts as fail
    const rubric = execution?.checks.find((c) => c.matcher === 'llm_rubric');
    expect(rubric?.verdict).toBe('disputed');
    expect(rubric?.passed).toBe(false);

    // ...and the report lists it separately.
    const report = buildReport(store.readMeta('jr-disputed'), store.readResults('jr-disputed'));
    expect(report.judge).toEqual({ rubricChecks: 1, disputed: 1, transports: ['messages'] });
    const html = renderHtmlReport(report);
    expect(html).toContain('Judge disputes');
    expect(html).toContain('1/1');
  });

  it('records the claude-agent judge transport in the record and report', async () => {
    const suite = rubricSuite();
    let i = 0;
    const transport: JudgeTransport = async () => [PASS, PASS][i++ % 2] as string;
    // A judge configured to use the claude-agent transport mode (auth reused
    // from Claude Code) — the transport fn is faked, only the label is asserted.
    const judge = new Judge(transport, 'fake-judge-model', 'claude-agent');
    const { results } = await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 1,
      concurrency: 1,
      runId: 'jr-agent',
      now: fixedNow,
      judge,
    });
    const rubric = results[0]?.checks.find((c) => c.matcher === 'llm_rubric');
    expect(rubric?.transport).toBe('claude-agent');
    const report = buildReport(store.readMeta('jr-agent'), store.readResults('jr-agent'));
    expect(report.judge?.transports).toEqual(['claude-agent']);
  });

  it('throws SuiteValidationError when llm_rubric exists but no judge is provided', async () => {
    const suite = rubricSuite();
    await expect(
      runSuite(suite, storeRoot, createAdapter(suite.adapter), store, { reps: 1, now: fixedNow }),
    ).rejects.toBeInstanceOf(SuiteValidationError);
  });
});

describe('positive_when + labels → precision/recall over executions', () => {
  const labeledSuite = () =>
    parseSuite({
      name: 'labeled',
      adapter: { type: 'shell', command: 'node', args: verdictAgentArgs },
      positive_when: { regex: 'METHOD:\\s*DELIVERY' },
      cases: [
        {
          id: 'true-positive-case',
          label: 'positive',
          input: { prompt: 'Please deliver these tomorrow.' },
          checks: [{ contains: 'METHOD' }],
        },
        {
          id: 'true-negative-case',
          label: 'negative',
          input: { prompt: 'I will pick this up.' },
          checks: [{ contains: 'METHOD' }],
        },
        {
          id: 'unlabeled-case',
          input: { prompt: 'Collect at the counter.' },
          checks: [{ contains: 'METHOD' }],
        },
      ],
    });

  it('records positive per execution and reports a perfect P/R for a perfect agent', async () => {
    const suite = labeledSuite();
    const { results } = await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 2,
      concurrency: 1,
      runId: 'pr-run',
      now: fixedNow,
    });
    // positive recorded on every execution (suite defines positive_when)
    expect(results.every((r) => r.positive !== undefined)).toBe(true);

    const report = buildReport(store.readMeta('pr-run'), store.readResults('pr-run'));
    // Only the 2 labeled cases × 2 reps = 4 samples; unlabeled case excluded.
    expect(report.precisionRecall?.samples).toBe(4);
    expect(report.precisionRecall?.counts).toEqual({ tp: 2, fp: 0, fn: 0, tn: 2 });
    expect(report.precisionRecall?.precision).toBe(1);
    expect(report.precisionRecall?.recall).toBe(1);
    expect(report.precisionRecall?.f1).toBe(1);

    const html = renderHtmlReport(report);
    expect(html).toContain('Precision / Recall');
    expect(html).toContain('4 execution samples');
  });

  it('omits the P/R section entirely without labels', async () => {
    const suite = parseSuite({
      name: 'no-labels',
      adapter: { type: 'shell', command: 'node', args: verdictAgentArgs },
      positive_when: { regex: 'DELIVERY' },
      cases: [{ id: 'c', input: { prompt: 'x' }, checks: [{ contains: 'METHOD' }] }],
    });
    await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 1,
      runId: 'no-labels',
      now: fixedNow,
    });
    const report = buildReport(store.readMeta('no-labels'), store.readResults('no-labels'));
    expect(report.precisionRecall).toBeUndefined();
    expect(renderHtmlReport(report)).not.toContain('Precision / Recall');
  });

  it('omits the P/R section when labels exist but positive_when is absent', async () => {
    const suite = parseSuite({
      name: 'labels-no-pw',
      adapter: { type: 'shell', command: 'node', args: verdictAgentArgs },
      cases: [
        { id: 'c', label: 'positive', input: { prompt: 'deliver' }, checks: [{ contains: 'METHOD' }] },
      ],
    });
    await runSuite(suite, storeRoot, createAdapter(suite.adapter), store, {
      reps: 1,
      runId: 'labels-no-pw',
      now: fixedNow,
    });
    const report = buildReport(store.readMeta('labels-no-pw'), store.readResults('labels-no-pw'));
    expect(report.precisionRecall).toBeUndefined();
  });
});
