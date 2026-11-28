import { Store, DEFAULT_STORE_ROOT } from '../core/store.js';
import { printJson, type GlobalOptions } from './output.js';

export interface ListCommandOptions {
  out?: string;
}

/**
 * `7runs list` shows stored runs, newest first, with the label, date and raw
 * fraction of executions that passed. Use `7runs report` for the pass rate
 * and its Wilson confidence interval.
 */
export function listCommand(opts: ListCommandOptions, global: GlobalOptions): void {
  const store = new Store(opts.out ?? DEFAULT_STORE_ROOT);
  const runs = store.listRuns();

  if (global.json) {
    printJson(runs);
    return;
  }

  if (runs.length === 0) {
    if (!global.quiet) {
      process.stdout.write('No runs found.\n');
    }
    return;
  }

  const rows = runs.map((r) => ({
    id: r.id,
    date: r.createdAt,
    label: r.label ?? '-',
    passed: `${r.passExecutions}/${r.executions}`,
    suite: r.suiteName,
  }));

  const widths = {
    id: colWidth(rows, (r) => r.id, 'RUN ID'),
    date: colWidth(rows, (r) => r.date, 'DATE'),
    label: colWidth(rows, (r) => r.label, 'LABEL'),
    passed: colWidth(rows, (r) => r.passed, 'PASSED'),
  };

  const header = `${pad('RUN ID', widths.id)}  ${pad('DATE', widths.date)}  ${pad('LABEL', widths.label)}  ${pad('PASSED', widths.passed)}  SUITE`;
  process.stdout.write(header + '\n');
  for (const r of rows) {
    process.stdout.write(
      `${pad(r.id, widths.id)}  ${pad(r.date, widths.date)}  ${pad(r.label, widths.label)}  ${pad(r.passed, widths.passed)}  ${r.suite}\n`,
    );
  }
}

function colWidth<T>(rows: T[], get: (row: T) => string, header: string): number {
  return rows.reduce((max, row) => Math.max(max, get(row).length), header.length);
}

function pad(value: string, width: number): string {
  return value.padEnd(width, ' ');
}
