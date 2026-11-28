import { JudgeError } from '../errors.js';
import { createAnthropicTransport, createClaudeAgentTransport } from './llm.js';

/**
 * LLM judge for `llm_rubric` checks.
 *
 * Integrity rules:
 *  - every rubric is judged TWICE, independently;
 *  - if the two judgments disagree, the check result is `disputed` — counted
 *    as fail for pass_rate but listed separately in the report;
 *  - the judge model, prompts, and raw judge outputs are all stored in the run
 *    record for auditability.
 */

export const DEFAULT_JUDGE_MODEL = 'claude-sonnet-5';

/**
 * How the judge reaches a model:
 *  - `messages`     — the default transport uses the official Messages API
 *                     (`@anthropic-ai/sdk`) and requires `ANTHROPIC_API_KEY`.
 *  - `claude-agent` — the Claude Agent SDK, reusing Claude Code's own auth so
 *                     key-less users can still run `llm_rubric` checks.
 */
export type JudgeTransportMode = 'messages' | 'claude-agent';

export const DEFAULT_JUDGE_TRANSPORT: JudgeTransportMode = 'messages';

/** One independent judgment. */
export interface Judgment {
  verdict: 'pass' | 'fail';
  reasoning: string;
  /** The judge's raw, unedited response text. */
  raw: string;
}

/** The outcome of double-judging one rubric against one output. */
export interface RubricJudgment {
  verdict: 'pass' | 'fail' | 'disputed';
  judgments: [Judgment, Judgment];
  model: string;
  /** Which transport produced these judgments — stored for audit. */
  transport: JudgeTransportMode;
  /** The exact prompt both judges received. */
  prompt: string;
}

/**
 * Transport abstraction: given a prompt, return the judge model's raw text.
 * Production uses the Anthropic SDK; tests inject a deterministic fake.
 */
export type JudgeTransport = (prompt: string, model: string, signal?: AbortSignal) => Promise<string>;

/** Build the judge prompt. Exported so tests and audits can pin its exact shape. */
export function buildJudgePrompt(rubric: string, taskPrompt: string, output: string): string {
  return `You are an impartial evaluator inside an automated agent-testing tool. Judge ONLY whether the agent's output satisfies the rubric — not style, not effort, not whether you would have answered differently.

<rubric>
${rubric}
</rubric>

<task_given_to_agent>
${taskPrompt}
</task_given_to_agent>

<agent_output>
${output}
</agent_output>

Answer in EXACTLY this format (first line must be the verdict):
VERDICT: PASS
REASON: <one short paragraph>

or

VERDICT: FAIL
REASON: <one short paragraph>`;
}

/** Parse a judge response; throws {@link JudgeError} when no verdict is found. */
export function parseJudgeResponse(raw: string): Judgment {
  const match = /^\s*VERDICT:\s*(PASS|FAIL)\b/im.exec(raw);
  if (match === null) {
    throw new JudgeError(
      `judge response contained no parseable verdict (expected "VERDICT: PASS" or "VERDICT: FAIL"): ${JSON.stringify(raw.slice(0, 200))}`,
    );
  }
  const verdict = (match[1] as string).toUpperCase() === 'PASS' ? 'pass' : 'fail';
  const reasonMatch = /REASON:\s*([\s\S]*)/i.exec(raw);
  return {
    verdict,
    reasoning: (reasonMatch?.[1] ?? '').trim(),
    raw,
  };
}

export class Judge {
  constructor(
    private readonly transport: JudgeTransport,
    public readonly model: string = DEFAULT_JUDGE_MODEL,
    /** Recorded on every judgment for auditability. */
    public readonly transportMode: JudgeTransportMode = DEFAULT_JUDGE_TRANSPORT,
  ) {}

  /** Double-judge one rubric; disagreement yields `disputed` (never averaged away). */
  public async judgeRubric(
    rubric: string,
    taskPrompt: string,
    output: string,
    signal?: AbortSignal,
  ): Promise<RubricJudgment> {
    const prompt = buildJudgePrompt(rubric, taskPrompt, output);
    // Two independent samples. Sequential (not Promise.all) to keep judge API
    // pressure low; correctness does not depend on ordering.
    const first = parseJudgeResponse(await this.transport(prompt, this.model, ...(signal ? [signal] : [])));
    signal?.throwIfAborted();
    const second = parseJudgeResponse(await this.transport(prompt, this.model, ...(signal ? [signal] : [])));
    const verdict: RubricJudgment['verdict'] =
      first.verdict === second.verdict ? first.verdict : 'disputed';
    return {
      verdict,
      judgments: [first, second],
      model: this.model,
      transport: this.transportMode,
      prompt,
    };
  }
}

/**
 * Build the judge transport for a mode. Both wrap failures as
 * {@link JudgeError} (infra) so a credentials/credit problem aborts the run
 * without persisting a partial record, rather than being scored as a fail.
 */
export function createJudgeTransport(mode: JudgeTransportMode): JudgeTransport {
  const wrap = (message: string): Error => new JudgeError(`judge ${message}`);
  return mode === 'claude-agent'
    ? createClaudeAgentTransport(wrap)
    : createAnthropicTransport(wrap);
}

/**
 * The default judge transport uses the Messages API. Retained as a named
 * helper for tests and callers that want the default path explicitly.
 */
export function createAnthropicJudgeTransport(): JudgeTransport {
  return createJudgeTransport('messages');
}
