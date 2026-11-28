import { z } from 'zod';

/**
 * Each check is an object with exactly one matcher key. Cases accept both
 * deterministic checks and the model-based `llm_rubric` check.
 */

const regexArg = z.union([
  z.string().min(1),
  z
    .object({
      pattern: z.string().min(1),
      flags: z.string().optional(),
    })
    .strict(),
]);

const jsonPathEqualsArg = z
  .object({
    path: z.string().min(1),
    // The expected value may be any JSON value, including null. It must be
    // present as a key (checked below).
    value: z.unknown(),
  })
  .strict()
  .refine((v) => 'value' in v, { message: '`value` is required for json_path_equals' });

export const equalsCheck = z.object({ equals: z.string() }).strict();
export const containsCheck = z.object({ contains: z.string().min(1) }).strict();
export const notContainsCheck = z.object({ not_contains: z.string().min(1) }).strict();
export const regexCheck = z.object({ regex: regexArg }).strict();
export const jsonSchemaCheck = z.object({ json_schema: z.unknown() }).strict();
export const jsonPathEqualsCheck = z.object({ json_path_equals: jsonPathEqualsArg }).strict();
export const fileExistsCheck = z.object({ file_exists: z.string().min(1) }).strict();

/** Model-based matcher: a rubric string judged twice by an LLM judge. */
export const llmRubricCheck = z.object({ llm_rubric: z.string().min(1) }).strict();

/** The deterministic matchers — usable both as case checks and as `positive_when`. */
export const deterministicCheckSchema = z.union([
  equalsCheck,
  containsCheck,
  notContainsCheck,
  regexCheck,
  jsonSchemaCheck,
  jsonPathEqualsCheck,
  fileExistsCheck,
]);

export const checkSchema = z.union([
  equalsCheck,
  containsCheck,
  notContainsCheck,
  regexCheck,
  jsonSchemaCheck,
  jsonPathEqualsCheck,
  fileExistsCheck,
  llmRubricCheck,
]);

export type DeterministicCheckConfig = z.infer<typeof deterministicCheckSchema>;
export type LlmRubricCheckConfig = z.infer<typeof llmRubricCheck>;
export type CheckConfig = z.infer<typeof checkSchema>;
export type RegexArg = z.infer<typeof regexArg>;
