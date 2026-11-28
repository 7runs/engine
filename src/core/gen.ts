import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { GenError, SuiteValidationError } from '../errors.js';
import { parseCaseList } from './suite.js';
import type { LoadedSuite, SuiteCase } from './suite.js';

/**
 * `7runs gen` uses a model to propose new golden cases.
 * ALWAYS produces a draft for human review — this module never writes to the
 * suite file, and the CLI never overwrites an existing draft.
 */

/** Same transport shape as the judge: prompt in, raw model text out. */
export type GenTransport = (prompt: string, model: string) => Promise<string>;

export interface GenResult {
  /** Validated, de-duplicated proposed cases. */
  cases: SuiteCase[];
  /** Ids dropped because they collide with existing suite cases. */
  droppedDuplicateIds: string[];
  /** Full audit trail: the exact prompt(s) and raw response(s). */
  attempts: Array<{ prompt: string; raw: string }>;
  model: string;
}

/** Cap on fixture bytes embedded per file — context, not a data dump. */
const FIXTURE_EXCERPT_BYTES = 2048;

/** Build the generation prompt from the suite + fixture excerpts. */
export function buildGenPrompt(loaded: LoadedSuite, count: number): string {
  const { suite, suiteDir } = loaded;

  const fixtureExcerpts: string[] = [];
  const seen = new Set<string>();
  for (const c of suite.cases) {
    for (const rel of c.input.files) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      const file = path.resolve(suiteDir, rel);
      if (existsSync(file)) {
        const text = readFileSync(file, 'utf8').slice(0, FIXTURE_EXCERPT_BYTES);
        fixtureExcerpts.push(`--- ${rel} ---\n${text}`);
      }
    }
  }

  const existingCases = stringifyYaml(suite.cases);

  return `You are helping expand a golden test suite for an AI agent. Propose ${count} NEW test cases in the same style and check vocabulary as the existing ones.

The suite (YAML) under test:
<suite name="${suite.name}">
${existingCases}
</suite>
${fixtureExcerpts.length > 0 ? `\nExcerpts of fixture files referenced by existing cases:\n<fixtures>\n${fixtureExcerpts.join('\n\n')}\n</fixtures>\n` : ''}
Rules:
- Each case needs: unique "id" (kebab-case, NOT one of the existing ids), "input" with a "prompt" (only reference "files" that already exist in the fixtures above), and at least one "checks" entry using ONLY these matchers: equals, contains, not_contains, regex, json_schema, json_path_equals, file_exists, llm_rubric.
- If existing cases carry "label" (positive/negative), label the new ones consistently.
- Aim for coverage the suite lacks: edge cases, near-misses that should NOT trigger, format violations.
- Output ONLY a YAML document of this exact shape, with no prose before or after:

cases:
  - id: example-id
    input:
      prompt: "..."
    checks:
      - contains: "..."`;
}

/** Extract the YAML payload (tolerates a fenced code block). */
function extractYaml(raw: string): string {
  const fenced = /```(?:yaml|yml)?\s*\n([\s\S]*?)```/.exec(raw);
  return (fenced?.[1] ?? raw).trim();
}

/** Parse + validate a model response into cases. Throws SuiteValidationError/GenError. */
export function parseGenResponse(raw: string): SuiteCase[] {
  let doc: unknown;
  try {
    doc = parseYaml(extractYaml(raw));
  } catch (err) {
    throw new GenError(`model output is not valid YAML: ${(err as Error).message}`);
  }
  if (doc === null || typeof doc !== 'object' || !('cases' in (doc as object))) {
    throw new GenError('model output is missing the top-level "cases" list');
  }
  return parseCaseList((doc as { cases: unknown }).cases, 'gen draft');
}

/**
 * Ask the model for draft cases. One bounded retry: if the first response
 * fails validation, the error is fed back once; a second failure throws.
 */
export async function generateDraftCases(
  loaded: LoadedSuite,
  transport: GenTransport,
  model: string,
  count: number,
): Promise<GenResult> {
  const prompt = buildGenPrompt(loaded, count);
  const attempts: GenResult['attempts'] = [];

  let cases: SuiteCase[] | null = null;
  let firstError: Error | null = null;

  const first = await transport(prompt, model);
  attempts.push({ prompt, raw: first });
  try {
    cases = parseGenResponse(first);
  } catch (err) {
    if (!(err instanceof GenError) && !(err instanceof SuiteValidationError)) throw err;
    firstError = err;
  }

  if (cases === null) {
    const retryPrompt = `${prompt}\n\nYour previous output was rejected with this validation error — fix it and output ONLY the corrected YAML document:\n${(firstError as Error).message}`;
    const second = await transport(retryPrompt, model);
    attempts.push({ prompt: retryPrompt, raw: second });
    try {
      cases = parseGenResponse(second);
    } catch (err) {
      if (err instanceof GenError || err instanceof SuiteValidationError) {
        throw new GenError(
          `model produced unusable draft cases twice — last error: ${(err as Error).message}`,
        );
      }
      throw err;
    }
  }

  // Never propose ids that collide with existing suite cases.
  const existingIds = new Set(loaded.suite.cases.map((c) => c.id));
  const droppedDuplicateIds = cases.filter((c) => existingIds.has(c.id)).map((c) => c.id);
  const kept = cases.filter((c) => !existingIds.has(c.id));
  if (kept.length === 0) {
    throw new GenError('every proposed case id collided with an existing case — nothing to draft');
  }

  return { cases: kept, droppedDuplicateIds, attempts, model };
}

/** Render the draft file: banner + cases, ready for human review. */
export function renderDraft(result: GenResult, suiteName: string): string {
  const banner = `# DRAFT cases proposed by 7runs gen for suite '${suiteName}' — model: ${result.model}
# Review before use. 7runs NEVER adds cases to your suite automatically:
# edit what's wrong, delete what's bad, then copy the survivors into the
# suite's 'cases:' list yourself.
`;
  return banner + stringifyYaml({ cases: result.cases });
}
