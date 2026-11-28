import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MatchResult } from './matchers/index.js';
import type { Suite } from './suite.js';
import type { AdapterErrorInfo, AdapterStatus, TokenUsage } from '../adapters/types.js';

/**
 * Filesystem store for immutable run records. Layout:
 *   <root>/runs/<run-id>/
 *     meta.json               reproducibility snapshot + summary
 *     results.jsonl           one line per (case × rep) execution
 *     raw/<case>/<rep>.json   full raw output/transcript per execution
 *
 * No database. A run is written only once, completely — never partially.
 */

export const DEFAULT_STORE_ROOT = '.7runs';

/** One check outcome as persisted in results.jsonl (details live in raw/). */
export interface StoredCheck {
  matcher: string;
  passed: boolean;
  message?: string;
  /**
   * llm_rubric only: the double-judgment verdict. `disputed` (the two judges
   * disagreed) counts as fail for pass_rate but is listed separately.
   */
  verdict?: 'pass' | 'fail' | 'disputed';
  /**
   * For llm_rubric, the judge transport that produced the verdict is `messages` (Messages API) or `claude-agent` (Agent SDK).
   */
  transport?: 'messages' | 'claude-agent';
}

/** One (case × rep) execution — one line of results.jsonl. */
export interface ExecutionResult {
  caseId: string;
  rep: number;
  passed: boolean;
  /** Provider-independent execution outcome. Optional only for old records. */
  status?: AdapterStatus;
  error?: AdapterErrorInfo;
  timedOut: boolean;
  exitCode: number | null;
  durationMs: number;
  infraRetries: number;
  checks: StoredCheck[];
  usage?: TokenUsage;
  /**
   * The agent's "positive" verdict per the suite's positive_when matcher —
   * present only when the suite defines positive_when. Feeds precision/recall
   * over labeled cases (one sample per execution).
   */
  positive?: boolean;
}

/** The full raw record persisted at raw/<case>/<rep>.json for auditability. */
export interface RawRecord {
  caseId: string;
  rep: number;
  prompt: string;
  files: string[];
  output: string;
  status?: AdapterStatus;
  error?: AdapterErrorInfo;
  exitCode: number | null;
  timedOut: boolean;
  infraRetries: number;
  startedAt: string;
  durationMs: number;
  /** Full evaluation time including checks/judges; invocation latency is durationMs. */
  evaluationDurationMs?: number;
  checks: MatchResult[];
  usage?: TokenUsage;
  trace?: unknown;
  transcript?: unknown;
}

/** Aggregate counts stored in meta.json (raw pass fractions; no derived stats). */
export interface RunSummary {
  cases: number;
  reps: number;
  executions: number;
  passExecutions: number;
  failExecutions: number;
}

/** meta.json — everything needed to reproduce and identify a run. */
export interface RunMeta {
  id: string;
  label: string | null;
  createdAt: string;
  tool: { name: string; version: string };
  reps: number;
  concurrency: number;
  timeoutMs: number;
  filter: string | null;
  suitePath: string;
  /** Full validated suite snapshot (adapter config + model ids included). */
  suite: Suite;
  caseIds: string[];
  summary: RunSummary;
  /** Wall-clock duration of the whole run in ms (absent in older records). */
  durationMs?: number;
}

/** Summary row for `7runs list`. */
export interface RunListEntry {
  id: string;
  createdAt: string;
  label: string | null;
  suiteName: string;
  passExecutions: number;
  executions: number;
}

export class Store {
  public readonly root: string;

  constructor(root: string = DEFAULT_STORE_ROOT) {
    this.root = path.resolve(root);
  }

  private runsDir(): string {
    return path.join(this.root, 'runs');
  }

  public runDir(id: string): string {
    return path.join(this.runsDir(), id);
  }

  /**
   * Persist a complete run: meta.json, results.jsonl, and every raw record.
   * Called once, after the run has fully executed — never mid-run.
   */
  public writeRun(meta: RunMeta, results: ExecutionResult[], raws: RawRecord[]): string {
    const dir = this.runDir(meta.id);
    mkdirSync(dir, { recursive: true });

    writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');

    const jsonl = results.map((r) => JSON.stringify(r)).join('\n') + (results.length > 0 ? '\n' : '');
    writeFileSync(path.join(dir, 'results.jsonl'), jsonl, 'utf8');

    for (const raw of raws) {
      const caseDir = path.join(dir, 'raw', raw.caseId);
      mkdirSync(caseDir, { recursive: true });
      writeFileSync(path.join(caseDir, `${raw.rep}.json`), JSON.stringify(raw, null, 2) + '\n', 'utf8');
    }

    return dir;
  }

  /** Read a stored run's meta.json. */
  public readMeta(id: string): RunMeta {
    const file = path.join(this.runDir(id), 'meta.json');
    return JSON.parse(readFileSync(file, 'utf8')) as RunMeta;
  }

  /** Read a stored run's results.jsonl back into execution records. */
  public readResults(id: string): ExecutionResult[] {
    const file = path.join(this.runDir(id), 'results.jsonl');
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as ExecutionResult);
  }

  /** Write rendered reports next to the run record. Returns the file paths. */
  public writeReport(id: string, json: string, html: string): { jsonPath: string; htmlPath: string } {
    const dir = this.runDir(id);
    const jsonPath = path.join(dir, 'report.json');
    const htmlPath = path.join(dir, 'report.html');
    writeFileSync(jsonPath, json, 'utf8');
    writeFileSync(htmlPath, html, 'utf8');
    return { jsonPath, htmlPath };
  }

  /** List all stored runs, newest first. */
  public listRuns(): RunListEntry[] {
    const runsDir = this.runsDir();
    if (!existsSync(runsDir)) {
      return [];
    }
    const entries: RunListEntry[] = [];
    for (const name of readdirSync(runsDir)) {
      const metaFile = path.join(runsDir, name, 'meta.json');
      if (!existsSync(metaFile)) {
        continue;
      }
      try {
        const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as RunMeta;
        entries.push({
          id: meta.id,
          createdAt: meta.createdAt,
          label: meta.label,
          suiteName: meta.suite.name,
          passExecutions: meta.summary.passExecutions,
          executions: meta.summary.executions,
        });
      } catch {
        // Skip unreadable/corrupt run dirs rather than crash the listing.
      }
    }
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return entries;
  }

  /** Resolve a run id, treating `latest` as the most recent run. */
  public resolveRunId(idOrLatest: string): string | null {
    if (idOrLatest !== 'latest') {
      return existsSync(path.join(this.runDir(idOrLatest), 'meta.json')) ? idOrLatest : null;
    }
    const runs = this.listRuns();
    return runs.length > 0 ? (runs[0]?.id ?? null) : null;
  }
}
