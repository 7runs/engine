import { UsageError } from '../errors.js';
import { loadConfig } from '../core/config.js';
import { Store, DEFAULT_STORE_ROOT } from '../core/store.js';
import { buildReport, renderJsonReport } from '../report/json.js';
import { renderHtmlReport } from '../report/html.js';
import { printJson, type GlobalOptions } from './output.js';

export interface ReportCommandOptions {
  out?: string;
}

/**
 * `7runs report <run-id|latest>` — render HTML + JSON reports for a stored run.
 * Thin: resolve the run, build the report, write, print. No statistics here.
 */
export function reportCommand(
  idOrLatest: string,
  opts: ReportCommandOptions,
  global: GlobalOptions,
): void {
  const store = new Store(opts.out ?? DEFAULT_STORE_ROOT);
  const id = store.resolveRunId(idOrLatest);
  if (id === null) {
    throw new UsageError(
      idOrLatest === 'latest' ? 'no stored runs found' : `run not found: ${idOrLatest}`,
    );
  }

  const meta = store.readMeta(id);
  const results = store.readResults(id);
  const config = loadConfig();
  const report = buildReport(meta, results, config.prices);

  const { jsonPath, htmlPath } = store.writeReport(
    id,
    renderJsonReport(report),
    renderHtmlReport(report),
  );

  if (global.json) {
    printJson(report);
    return;
  }

  if (global.quiet) {
    process.stdout.write(`${htmlPath}\n`);
    return;
  }

  const m = report.metrics;
  const pctOf = (x: number): string => `${(x * 100).toFixed(1)}%`;
  process.stdout.write(`Report for run ${id} (${report.run.suiteName})\n`);
  process.stdout.write(
    `  pass rate: ${pctOf(m.overall.passRate)} (95% CI ${pctOf(m.overall.ci.low)}–${pctOf(m.overall.ci.high)}) · ${m.overall.passes}/${m.overall.executions} executions\n`,
  );
  process.stdout.write(
    `  flakiness: ${pctOf(m.flakiness.rate)} (${m.flakiness.flakyCases}/${m.flakiness.totalCases} cases)\n`,
  );
  process.stdout.write(`  HTML: ${htmlPath}\n`);
  process.stdout.write(`  JSON: ${jsonPath}\n`);
}
