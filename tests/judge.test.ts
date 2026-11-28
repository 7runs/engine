import { describe, expect, it } from 'vitest';
import {
  Judge,
  buildJudgePrompt,
  parseJudgeResponse,
  createJudgeTransport,
  DEFAULT_JUDGE_MODEL,
  DEFAULT_JUDGE_TRANSPORT,
} from '../src/core/judge.js';
import type { JudgeTransport } from '../src/core/judge.js';
import { JudgeError } from '../src/errors.js';

/** A transport returning scripted responses in order, recording every call. */
function scriptedTransport(responses: string[]): { transport: JudgeTransport; calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  const transport: JudgeTransport = async (prompt, _model) => {
    calls.push(prompt);
    const next = responses[i++];
    if (next === undefined) {
      throw new Error('scripted transport exhausted');
    }
    return next;
  };
  return { transport, calls };
}

const PASS = 'VERDICT: PASS\nREASON: The output satisfies the rubric.';
const FAIL = 'VERDICT: FAIL\nREASON: The output misses the required finding.';

describe('parseJudgeResponse', () => {
  it('parses PASS and FAIL with reasons', () => {
    expect(parseJudgeResponse(PASS)).toMatchObject({ verdict: 'pass' });
    expect(parseJudgeResponse(FAIL)).toMatchObject({
      verdict: 'fail',
      reasoning: 'The output misses the required finding.',
    });
  });

  it('is case-insensitive and tolerates leading whitespace', () => {
    expect(parseJudgeResponse('  verdict: pass\nREASON: ok').verdict).toBe('pass');
  });

  it('takes the FIRST verdict line when a preamble mentions none', () => {
    expect(parseJudgeResponse('Some analysis...\nVERDICT: FAIL\nREASON: no').verdict).toBe('fail');
  });

  it('throws JudgeError on an unparseable response (never silently pass/fail)', () => {
    expect(() => parseJudgeResponse('I think it looks fine.')).toThrow(JudgeError);
    expect(() => parseJudgeResponse('')).toThrow(JudgeError);
  });

  it('preserves the raw response for the audit trail', () => {
    expect(parseJudgeResponse(PASS).raw).toBe(PASS);
  });
});

describe('Judge — double judgment', () => {
  it('agreeing PASS × 2 → pass, and judges exactly twice', async () => {
    const { transport, calls } = scriptedTransport([PASS, PASS]);
    const judge = new Judge(transport, 'test-model');
    const result = await judge.judgeRubric('rubric', 'task', 'output');
    expect(result.verdict).toBe('pass');
    expect(result.judgments).toHaveLength(2);
    expect(calls).toHaveLength(2);
    // Both judges must receive the identical prompt.
    expect(calls[0]).toBe(calls[1]);
  });

  it('agreeing FAIL × 2 → fail', async () => {
    const { transport } = scriptedTransport([FAIL, FAIL]);
    const result = await new Judge(transport).judgeRubric('r', 't', 'o');
    expect(result.verdict).toBe('fail');
  });

  it('disagreement → disputed, never averaged away', async () => {
    const { transport } = scriptedTransport([PASS, FAIL]);
    const result = await new Judge(transport).judgeRubric('r', 't', 'o');
    expect(result.verdict).toBe('disputed');
    expect(result.judgments[0].verdict).toBe('pass');
    expect(result.judgments[1].verdict).toBe('fail');
  });

  it('records model and the exact prompt for auditability', async () => {
    const { transport } = scriptedTransport([PASS, PASS]);
    const judge = new Judge(transport, 'audit-model');
    const result = await judge.judgeRubric('MY RUBRIC', 'MY TASK', 'MY OUTPUT');
    expect(result.model).toBe('audit-model');
    expect(result.prompt).toContain('MY RUBRIC');
    expect(result.prompt).toContain('MY TASK');
    expect(result.prompt).toContain('MY OUTPUT');
  });

  it('propagates JudgeError when a judgment is unparseable', async () => {
    const { transport } = scriptedTransport([PASS, 'garbled']);
    await expect(new Judge(transport).judgeRubric('r', 't', 'o')).rejects.toBeInstanceOf(JudgeError);
  });

  it('defaults to the configured default judge model', () => {
    const { transport } = scriptedTransport([]);
    expect(new Judge(transport).model).toBe(DEFAULT_JUDGE_MODEL);
    expect(DEFAULT_JUDGE_MODEL).toBe('claude-sonnet-5');
  });
});

describe('Judge — transport recording', () => {
  it('stamps the default transport (messages) on every judgment', async () => {
    const { transport } = scriptedTransport([PASS, PASS]);
    const result = await new Judge(transport, 'm').judgeRubric('r', 't', 'o');
    expect(DEFAULT_JUDGE_TRANSPORT).toBe('messages');
    expect(new Judge(transport).transportMode).toBe('messages');
    expect(result.transport).toBe('messages');
  });

  it('records the claude-agent transport when configured', async () => {
    const { transport } = scriptedTransport([FAIL, FAIL]);
    const judge = new Judge(transport, 'm', 'claude-agent');
    expect(judge.transportMode).toBe('claude-agent');
    const result = await judge.judgeRubric('r', 't', 'o');
    expect(result.transport).toBe('claude-agent');
  });
});

describe('createJudgeTransport', () => {
  it('builds a lazy claude-agent transport without constructing a client', () => {
    // The Agent SDK transport must not touch credentials until it is called,
    // so key-less users can construct the judge and fail only at call time.
    expect(typeof createJudgeTransport('claude-agent')).toBe('function');
  });
});

describe('buildJudgePrompt', () => {
  it('embeds rubric, task and output in delimited sections', () => {
    const prompt = buildJudgePrompt('R1', 'T1', 'O1');
    expect(prompt).toContain('<rubric>\nR1\n</rubric>');
    expect(prompt).toContain('<task_given_to_agent>\nT1\n</task_given_to_agent>');
    expect(prompt).toContain('<agent_output>\nO1\n</agent_output>');
    expect(prompt).toContain('VERDICT: PASS');
    expect(prompt).toContain('VERDICT: FAIL');
  });
});
