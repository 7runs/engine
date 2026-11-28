import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILENAME } from '../core/config.js';
import { printJson, type GlobalOptions } from './output.js';

/**
 * `7runs init` scaffolds 7runs.yaml, an example suite and the .7runs/ store.
 * It skips existing files and reports them as skipped.
 */

export const EXAMPLE_SUITE_FILENAME = 'example-suite.yaml';

const CONFIG_TEMPLATE = `# 7runs project configuration (all sections optional).
# API keys are NEVER read from this file — set ANTHROPIC_API_KEY in your env.

# Judge model for llm_rubric checks (default: claude-sonnet-5).
judge:
  model: claude-sonnet-5

# Editable price table (USD per million tokens) used for cost reporting.
# Update when prices change — 7runs never fabricates costs: executions whose
# model is missing from this table are reported as "unknown".
prices:
  claude-sonnet-5:
    input_per_mtok: 3
    output_per_mtok: 15
  claude-opus-4-8:
    input_per_mtok: 5
    output_per_mtok: 25
  claude-haiku-4-5:
    input_per_mtok: 1
    output_per_mtok: 5

# Project-wide defaults (CLI flags and suite defaults take precedence).
defaults:
  reps: 5
  concurrency: 4
  timeout_s: 60
`;

const EXAMPLE_SUITE_TEMPLATE = `# Example 7runs suite — runs offline (no API key needed).
# The "agent under test" is an inline Node script; point \`adapter\` at your
# real agent when you're ready:
#
#   adapter:
#     type: claude-agent
#     agent: .claude/agents/my-agent.md      # needs ANTHROPIC_API_KEY
#
# Run it:      7runs run ${EXAMPLE_SUITE_FILENAME}
# Report:      7runs report latest
name: example-suite
adapter:
  type: shell
  command: node
  prompt_via: stdin
  args:
    - "-e"
    - |
      let input = '';
      process.stdin.on('data', (c) => (input += c));
      process.stdin.on('end', () => {
        if (input.includes('json')) {
          process.stdout.write(JSON.stringify({ status: 'ok', score: 7 }));
        } else {
          process.stdout.write('VERDICT: CLEAN\\nNothing suspicious found.');
        }
      });
defaults:
  reps: 5
  concurrency: 4
  timeout_s: 30
cases:
  - id: verdict-format
    input:
      prompt: "Review this input:"
    checks:
      - regex: "VERDICT:\\\\s*(CLEAN|ISSUE_FOUND)"
      - not_contains: "ERROR"
  - id: json-shape
    input:
      prompt: "Return a json status object"
    checks:
      - json_schema:
          type: object
          required: [status, score]
          properties:
            status: { type: string }
            score: { type: number }
      - json_path_equals: { path: "status", value: "ok" }
`;

export interface InitOutcome {
  created: string[];
  skipped: string[];
}

/** Scaffold into `dir` (default cwd). Pure filesystem; no network. */
export function scaffold(dir: string): InitOutcome {
  const created: string[] = [];
  const skipped: string[] = [];

  const entries: Array<{ rel: string; content: string }> = [
    { rel: CONFIG_FILENAME, content: CONFIG_TEMPLATE },
    { rel: EXAMPLE_SUITE_FILENAME, content: EXAMPLE_SUITE_TEMPLATE },
  ];

  for (const { rel, content } of entries) {
    const file = path.join(dir, rel);
    if (existsSync(file)) {
      skipped.push(rel);
    } else {
      writeFileSync(file, content, 'utf8');
      created.push(rel);
    }
  }

  const storeDir = path.join(dir, '.7runs');
  if (existsSync(storeDir)) {
    skipped.push('.7runs/');
  } else {
    mkdirSync(path.join(storeDir, 'runs'), { recursive: true });
    created.push('.7runs/');
  }

  return { created, skipped };
}

export function initCommand(global: GlobalOptions): void {
  const outcome = scaffold(process.cwd());

  if (global.json) {
    printJson(outcome);
    return;
  }
  if (global.quiet) {
    return;
  }
  for (const f of outcome.created) {
    process.stdout.write(`created  ${f}\n`);
  }
  for (const f of outcome.skipped) {
    process.stdout.write(`skipped  ${f} (already exists)\n`);
  }
  process.stdout.write(
    `\nNext steps:\n  1. 7runs run ${EXAMPLE_SUITE_FILENAME}\n  2. 7runs report latest   (open the HTML report it prints)\n  3. Point the adapter at your real agent and add cases.\n`,
  );
}
