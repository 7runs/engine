#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import {
  AdapterError,
  ConfigValidationError,
  GenError,
  JudgeError,
  SuiteValidationError,
  UsageError,
} from './errors.js';
import { runCommand } from './cli/run.js';
import { listCommand } from './cli/list.js';
import { reportCommand } from './cli/report.js';
import { compareCommand } from './cli/compare.js';
import { initCommand } from './cli/init.js';
import { genCommand } from './cli/gen.js';
import { accountStatus, login, logout, withAccountRun } from './cli/account.js';
import { observeTechnicalRun } from './cli/technical-stats.js';
import type { GlobalOptions } from './cli/output.js';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

function globalOptions(program: Command): GlobalOptions {
  const opts = program.opts<{ json?: boolean; quiet?: boolean; color?: boolean }>();
  return {
    json: opts.json === true,
    quiet: opts.quiet === true,
    color: opts.color !== false,
  };
}

/** Map a typed error to a process exit code. */
function exitCodeFor(err: unknown): number {
  if (err instanceof UsageError) return 2;
  if (err instanceof SuiteValidationError) return 2;
  if (err instanceof ConfigValidationError) return 2;
  if (err instanceof AdapterError) return 3;
  if (err instanceof JudgeError) return 3;
  if (err instanceof GenError) return 3;
  return 1;
}

function reportError(err: unknown, global: GlobalOptions): void {
  const message = err instanceof Error ? err.message : String(err);
  if (global.json) {
    process.stdout.write(
      JSON.stringify({ error: err instanceof Error ? err.name : 'Error', message }, null, 2) + '\n',
    );
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exitCode = exitCodeFor(err);
}

async function guard(global: GlobalOptions, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (err) {
    reportError(err, global);
  }
}

const program = new Command();

program
  .name('7runs')
  .description('Test and evaluate AI agents: golden suites, N-rep runs, reliability reports.')
  .version(pkg.version, '-v, --version')
  .option('--json', 'machine-readable JSON output to stdout')
  .option('--quiet', 'minimal output')
  .option('--no-color', 'disable colored output');

program
  .command('init')
  .description('scaffold 7runs.yaml, an example suite, and the .7runs/ store')
  .action((_opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    return guard(global, () => initCommand(global));
  });

program
  .command('run')
  .description('execute a suite (case × N reps) and store an immutable run record')
  .argument('<suite.yaml>', 'path to the suite file')
  .option('-r, --reps <n>', 'repetitions per case (default: from suite, else 5)')
  .option('-c, --concurrency <c>', 'max concurrent invocations (default: from suite, else 4)')
  .option('--filter <tag|case-id>', 'run only cases matching this tag or case id')
  .option('--label <string>', 'label this run (e.g. "prompt-v2")')
  .option('--out <dir>', 'store root directory (default: .7runs)')
  .option('--ci', 'CI mode: compare against --baseline and exit 1 on regression')
  .option('--baseline <run-id>', 'baseline run id (or "latest") for --ci')
  .action(async (suitePath: string, opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    await guard(global, () => observeTechnicalRun(pkg.version, startEvaluation =>
      withAccountRun((authorize, signal) => runCommand(suitePath, opts, global, pkg.version, startEvaluation, authorize, signal))));
  });

program
  .command('login')
  .description('connect this CLI to a 7runs account and workspace')
  .option('--sandbox', 'connect to the online account sandbox')
  .action((opts, command: Command) => guard(globalOptions(command.parent as Command),
    () => login(opts.sandbox === true)));

program
  .command('account')
  .description('show the connected sandbox account and workspace')
  .action((_opts, command: Command) => guard(globalOptions(command.parent as Command), accountStatus));

program
  .command('logout')
  .description('disconnect the sandbox account from this CLI')
  .action((_opts, command: Command) => guard(globalOptions(command.parent as Command), logout));

program
  .command('compare')
  .description('regression report between two runs; exit 1 if regressions found')
  .argument('<run-A>', 'baseline run id (or "latest")')
  .argument('<run-B>', 'candidate run id (or "latest")')
  .option('--out <dir>', 'store root directory (default: .7runs)')
  .action((idA: string, idB: string, opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    return guard(global, () => compareCommand(idA, idB, opts, global));
  });

program
  .command('report')
  .description('render HTML + JSON report for a stored run')
  .argument('<run-id>', 'run id, or "latest" for the most recent run')
  .option('--out <dir>', 'store root directory (default: .7runs)')
  .action((idOrLatest: string, opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    return guard(global, () => reportCommand(idOrLatest, opts, global));
  });

program
  .command('gen')
  .description('LLM-proposed draft cases — written to a draft file for review, never auto-added')
  .argument('<suite.yaml>', 'path to the suite file')
  .option('--count <n>', 'how many cases to propose (default: 5)')
  .option('--model <model>', 'model to use (default: judge model)')
  .option(
    '--transport <mode>',
    'how gen reaches the model: messages (default, needs ANTHROPIC_API_KEY) or claude-agent (reuses Claude Code auth)',
  )
  .option('--out-file <path>', 'draft file path (default: <suite>.draft.yaml)')
  .action(async (suitePath: string, opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    await guard(global, () => genCommand(suitePath, opts, global));
  });

program
  .command('list')
  .description('list stored runs with label, date, and pass fraction')
  .option('--out <dir>', 'store root directory (default: .7runs)')
  .action((opts, command: Command) => {
    const global = globalOptions(command.parent as Command);
    return guard(global, () => listCommand(opts, global));
  });

await program.parseAsync(process.argv);
