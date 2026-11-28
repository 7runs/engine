import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GenError, UsageError } from '../errors.js';
import { loadConfig } from '../core/config.js';
import { generateDraftCases, renderDraft } from '../core/gen.js';
import { DEFAULT_JUDGE_MODEL, type JudgeTransportMode } from '../core/judge.js';
import { createAnthropicTransport, createClaudeAgentTransport } from '../core/llm.js';
import { loadSuite } from '../core/suite.js';
import { parsePositiveInt, printJson, type GlobalOptions } from './output.js';

export interface GenCommandOptions {
  count?: string;
  model?: string;
  transport?: string;
  outFile?: string;
}

const DEFAULT_COUNT = 5;

/**
 * `gen` defaults to the `messages` transport. The `claude-agent` transport
 * reuses Claude Code's own auth so key-less users can generate drafts too.
 * Config/suite schema is deliberately NOT extended — this is a CLI flag only.
 */
export const DEFAULT_GEN_TRANSPORT: JudgeTransportMode = 'messages';

export function parseTransport(value: string | undefined): JudgeTransportMode {
  if (value === undefined) return DEFAULT_GEN_TRANSPORT;
  if (value === 'messages' || value === 'claude-agent') return value;
  throw new UsageError(
    `--transport must be "messages" or "claude-agent", got ${JSON.stringify(value)}`,
  );
}

/**
 * `7runs gen <suite.yaml>` — propose draft cases. ALWAYS writes to a
 * draft file for human review; never touches the suite, never overwrites an
 * existing draft.
 */
export async function genCommand(
  suitePath: string,
  opts: GenCommandOptions,
  global: GlobalOptions,
): Promise<void> {
  const count = opts.count !== undefined ? parseFlagInt(opts.count, '--count') : DEFAULT_COUNT;
  const transportMode = parseTransport(opts.transport);
  const loaded = loadSuite(suitePath);
  const config = loadConfig();
  const model = opts.model ?? config.judge?.model ?? DEFAULT_JUDGE_MODEL;

  const draftPath = path.resolve(
    opts.outFile ??
      path.join(
        path.dirname(path.resolve(suitePath)),
        `${path.basename(suitePath).replace(/\.ya?ml$/i, '')}.draft.yaml`,
      ),
  );
  if (existsSync(draftPath)) {
    throw new UsageError(
      `draft file already exists: ${draftPath} — review/remove it, or pass --out-file`,
    );
  }

  const wrap = (message: string): GenError => new GenError(`gen ${message}`);
  const transport =
    transportMode === 'claude-agent'
      ? createClaudeAgentTransport(wrap)
      : createAnthropicTransport(wrap);
  const result = await generateDraftCases(loaded, transport, model, count);

  writeFileSync(draftPath, renderDraft(result, loaded.suite.name), 'utf8');

  if (global.json) {
    printJson({
      draft: draftPath,
      model: result.model,
      proposed: result.cases.map((c) => c.id),
      droppedDuplicateIds: result.droppedDuplicateIds,
    });
    return;
  }
  if (global.quiet) {
    process.stdout.write(`${draftPath}\n`);
    return;
  }
  process.stdout.write(`Draft written: ${draftPath}\n`);
  process.stdout.write(`Model: ${result.model} · proposed ${result.cases.length} case(s):\n`);
  for (const c of result.cases) {
    process.stdout.write(`  - ${c.id}\n`);
  }
  if (result.droppedDuplicateIds.length > 0) {
    process.stdout.write(
      `dropped ${result.droppedDuplicateIds.length} duplicate id(s): ${result.droppedDuplicateIds.join(', ')}\n`,
    );
  }
  process.stdout.write(
    `\nReview the draft, then copy the cases you trust into the suite yourself —\n7runs never adds cases automatically.\n`,
  );
}

function parseFlagInt(value: string, flag: string): number {
  try {
    return parsePositiveInt(value, flag);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
}
