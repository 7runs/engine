import { Ajv } from 'ajv';
import type { MatchResult } from './types.js';

// A single shared validator instance. `strict: false` means unknown keywords
// are ignored rather than throwing; `allErrors` collects every violation for
// the run record.
const ajv = new Ajv({ allErrors: true, strict: false });

/** Passes when the output parses as JSON and validates against the schema. */
export function jsonSchema(output: string, schema: unknown): MatchResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return {
      matcher: 'json_schema',
      passed: false,
      message: 'output is not valid JSON',
    };
  }

  let validate;
  try {
    validate = ajv.compile(schema as object);
  } catch (err) {
    return {
      matcher: 'json_schema',
      passed: false,
      message: `invalid JSON schema: ${(err as Error).message}`,
    };
  }

  const passed = validate(parsed) === true;
  return {
    matcher: 'json_schema',
    passed,
    ...(passed
      ? {}
      : { message: 'output failed JSON schema validation', details: validate.errors ?? [] }),
  };
}
