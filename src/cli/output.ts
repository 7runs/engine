/** Global CLI options shared by every command. */
export interface GlobalOptions {
  json: boolean;
  quiet: boolean;
  color: boolean;
}

/** Parse a positive-integer flag value or throw a message for the caller. */
export function parsePositiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${flag} must be a positive integer, got '${value}'`);
  }
  return n;
}

/** Emit a machine-readable JSON line to stdout. */
export function printJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}
