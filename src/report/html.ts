import type { RunReport } from './json.js';
import type { CostSummary, Stability, WilsonCI } from '../core/metrics.js';

/**
 * Self-contained single-file HTML report: inline CSS, zero JS, no CDN, works
 * offline. Dark mode via prefers-color-scheme; RTL-safe (user-provided strings
 * carry dir="auto", layout uses logical properties).
 */

export function renderHtmlReport(report: RunReport): string {
  const { run, metrics } = report;
  const title = `7runs report — ${run.suiteName}`;

  const caseRows = metrics.cases
    .map(
      (c) => `<tr>
  <td dir="auto" class="mono">${esc(c.caseId)}</td>
  <td>${stabilityBadge(c.stability)}</td>
  <td class="num">${c.passes}/${c.n}</td>
  <td class="num">${pct(c.passRate)} <span class="ci">${ci(c.ci)}</span></td>
  <td class="num">${ms(c.latency.p50)}</td>
  <td class="num">${ms(c.latency.p95)}</td>
  <td class="num">${ms(c.latency.max)}</td>
  <td class="num">${cost(c.cost)}</td>
</tr>`,
    )
    .join('\n');

  const pr = report.precisionRecall;
  const prSection =
    pr === undefined
      ? ''
      : `<section>
  <h2>Precision / Recall (labeled cases)</h2>
  <div class="cards">
    <div class="card"><div class="card-label">Precision</div><div class="card-value">${optPct(pr.precision)}</div></div>
    <div class="card"><div class="card-label">Recall</div><div class="card-value">${optPct(pr.recall)}</div></div>
    <div class="card"><div class="card-label">F1</div><div class="card-value">${optPct(pr.f1)}</div></div>
    <div class="card"><div class="card-label">TP / FP / FN / TN</div><div class="card-value">${pr.counts.tp} / ${pr.counts.fp} / ${pr.counts.fn} / ${pr.counts.tn}</div><div class="card-note">${'samples' in pr ? `${(pr as { samples: number }).samples} execution samples` : ''}</div></div>
  </div>
</section>`;

  const judge = report.judge;
  const judgeCard =
    judge === undefined
      ? ''
      : `
  <div class="card">
    <div class="card-label">Judge disputes</div>
    <div class="card-value">${judge.disputed}/${judge.rubricChecks}</div>
    <div class="card-note">disputed rubric judgments (counted as fail)</div>
  </div>`;

  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root {
  --bg: #ffffff; --fg: #1a1d21; --muted: #667085; --line: #e4e7ec;
  --card: #f8fafc; --pass: #067647; --fail: #b42318; --flaky: #b54708;
  --pass-bg: #ecfdf3; --fail-bg: #fef3f2; --flaky-bg: #fffaeb;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101418; --fg: #e6e9ec; --muted: #98a2b3; --line: #2b323b;
    --card: #171d24; --pass: #75e0a7; --fail: #f97066; --flaky: #fdb022;
    --pass-bg: #08351f; --fail-bg: #42120d; --flaky-bg: #3d2705;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 24px; background: var(--bg); color: var(--fg);
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Vazirmatn", sans-serif;
}
main { max-inline-size: 960px; margin-inline: auto; }
h1 { font-size: 1.35rem; margin-block: 0 4px; }
h2 { font-size: 1.05rem; margin-block: 28px 10px; }
.sub { color: var(--muted); margin-block-end: 20px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; }
.cards { display: flex; flex-wrap: wrap; gap: 12px; }
.card {
  background: var(--card); border: 1px solid var(--line); border-radius: 10px;
  padding: 14px 18px; min-inline-size: 150px; flex: 1;
}
.card-label { color: var(--muted); font-size: 0.8rem; }
.card-value { font-size: 1.25rem; font-weight: 600; margin-block-start: 2px; }
.card-note { color: var(--muted); font-size: 0.78rem; margin-block-start: 2px; }
table { border-collapse: collapse; inline-size: 100%; margin-block-start: 8px; }
th, td { padding: 8px 10px; border-block-end: 1px solid var(--line); text-align: start; }
th { color: var(--muted); font-weight: 600; font-size: 0.8rem; }
td.num, th.num { text-align: end; font-variant-numeric: tabular-nums; }
.ci { color: var(--muted); font-size: 0.82em; white-space: nowrap; }
.badge {
  display: inline-block; border-radius: 999px; padding: 2px 10px;
  font-size: 0.78rem; font-weight: 600; white-space: nowrap;
}
.badge.stable_pass { color: var(--pass); background: var(--pass-bg); }
.badge.stable_fail { color: var(--fail); background: var(--fail-bg); }
.badge.flaky { color: var(--flaky); background: var(--flaky-bg); }
footer { color: var(--muted); font-size: 0.8rem; margin-block-start: 32px; }
</style>
</head>
<body>
<main>
<h1 dir="auto">${esc(run.suiteName)}</h1>
<div class="sub">
  run <span class="mono">${esc(run.id)}</span>${run.label !== null ? ` · label <span class="mono" dir="auto">${esc(run.label)}</span>` : ''}
  · ${esc(run.createdAt)} · ${run.caseCount} cases × ${run.reps} reps${run.filter !== null ? ` · filter <span class="mono" dir="auto">${esc(run.filter)}</span>` : ''}
</div>

<div class="cards">
  <div class="card">
    <div class="card-label">Pass rate</div>
    <div class="card-value">${pct(metrics.overall.passRate)}</div>
    <div class="card-note">${ci(metrics.overall.ci)} · ${metrics.overall.passes}/${metrics.overall.executions} executions</div>
  </div>
  <div class="card">
    <div class="card-label">Flakiness</div>
    <div class="card-value">${pct(metrics.flakiness.rate)}</div>
    <div class="card-note">${metrics.flakiness.flakyCases}/${metrics.flakiness.totalCases} cases flaky</div>
  </div>
  <div class="card">
    <div class="card-label">Latency (p50 / p95)</div>
    <div class="card-value">${ms(metrics.latency.p50)} / ${ms(metrics.latency.p95)}</div>
    <div class="card-note">max ${ms(metrics.latency.max)}</div>
  </div>
  <div class="card">
    <div class="card-label">Cost</div>
    <div class="card-value">${cost(metrics.cost)}</div>
    <div class="card-note">${costNote(metrics.cost)}</div>
  </div>
  <div class="card">
    <div class="card-label">Duration</div>
    <div class="card-value">${run.durationMs !== null ? ms(run.durationMs) : ms(metrics.totalAgentTimeMs)}</div>
    <div class="card-note">${run.durationMs !== null ? `agent time ${ms(metrics.totalAgentTimeMs)}` : 'sum of agent executions'}</div>
  </div>${judgeCard}
</div>

<section>
<h2>Cases</h2>
<table>
<thead>
<tr><th>Case</th><th>Stability</th><th class="num">Passed</th><th class="num">Pass rate (95% CI)</th><th class="num">p50</th><th class="num">p95</th><th class="num">max</th><th class="num">Cost</th></tr>
</thead>
<tbody>
${caseRows}
</tbody>
</table>
</section>
${prSection}
<footer>Generated by ${esc(run.tool.name)} v${esc(run.tool.version)} · pass rates are shown with Wilson 95% confidence intervals — a bare percentage would overstate certainty.</footer>
</main>
</body>
</html>
`;
}

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function optPct(x: number | null): string {
  return x === null ? '—' : pct(x);
}

function ci(interval: WilsonCI): string {
  return `(95% CI ${pct(interval.low)}–${pct(interval.high)})`;
}

function ms(x: number): string {
  if (x >= 60_000) return `${(x / 60_000).toFixed(1)} min`;
  if (x >= 1_000) return `${(x / 1_000).toFixed(2)} s`;
  return `${Math.round(x)} ms`;
}

function cost(c: CostSummary | null): string {
  return c === null ? 'unknown' : `$${c.totalUsd.toFixed(4)}`;
}

function costNote(c: CostSummary | null): string {
  if (c === null) return 'adapter reported no token usage';
  const partial = c.unknown > 0 ? ` (${c.unknown} executions unpriced)` : '';
  return `mean $${c.meanUsd.toFixed(4)} / execution${partial}`;
}

function stabilityBadge(s: Stability): string {
  const label = s === 'stable_pass' ? 'stable pass' : s === 'stable_fail' ? 'stable fail' : 'flaky';
  return `<span class="badge ${s}">${label}</span>`;
}
