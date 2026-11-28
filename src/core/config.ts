import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { ConfigValidationError } from '../errors.js';

/**
 * Project-level `7runs.yaml`: default judge model, editable model
 * price table, default reps/concurrency/timeout. The file is optional — a
 * missing file yields an empty config. API keys are NEVER read from or written
 * to this file; they come from the environment only.
 */

const priceSchema = z
  .object({
    input_per_mtok: z.number().nonnegative(),
    output_per_mtok: z.number().nonnegative(),
  })
  .strict();

const configSchema = z
  .object({
    judge: z
      .object({
        model: z.string().min(1).optional(),
        /** Default judge transport: `messages` or `claude-agent`. */
        transport: z.enum(['messages', 'claude-agent']).optional(),
      })
      .strict()
      .optional(),
    prices: z.record(z.string(), priceSchema).default({}),
    defaults: z
      .object({
        reps: z.number().int().positive().optional(),
        concurrency: z.number().int().positive().optional(),
        timeout_s: z.number().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type SevenRunsConfig = z.infer<typeof configSchema>;

export const CONFIG_FILENAME = '7runs.yaml';

const EMPTY_CONFIG: SevenRunsConfig = { prices: {} };

/**
 * Load `7runs.yaml` from `dir` (default: cwd). A missing file is not an error —
 * it returns the empty config. A present-but-invalid file throws
 * {@link ConfigValidationError}: a silently ignored config would mean silently
 * wrong cost numbers.
 */
export function loadConfig(dir: string = process.cwd()): SevenRunsConfig {
  const file = path.join(dir, CONFIG_FILENAME);

  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return EMPTY_CONFIG;
    }
    throw new ConfigValidationError(`cannot read '${file}': ${(err as Error).message}`);
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new ConfigValidationError(`invalid YAML in '${file}': ${(err as Error).message}`);
  }

  // An empty file parses to null — treat as empty config.
  if (raw === null || raw === undefined) {
    return EMPTY_CONFIG;
  }

  const result = configSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `  • ${where}: ${issue.message}`;
    });
    throw new ConfigValidationError(`invalid config '${file}':\n${lines.join('\n')}`);
  }
  return result.data;
}
