import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildGenPrompt,
  generateDraftCases,
  parseGenResponse,
  renderDraft,
} from '../src/core/gen.js';
import type { GenTransport } from '../src/core/gen.js';
import { parseTransport, DEFAULT_GEN_TRANSPORT } from '../src/cli/gen.js';
import { loadSuite } from '../src/core/suite.js';
import type { LoadedSuite } from '../src/core/suite.js';
import { GenError, UsageError } from '../src/errors.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), '7runs-gen-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SUITE_YAML = `
name: gen-target
adapter:
  type: shell
  command: node
positive_when:
  regex: "VERDICT"
cases:
  - id: existing-case
    label: positive
    input:
      prompt: "check this"
      files: [fixtures/sample.txt]
    checks:
      - contains: "VERDICT"
`;

function loadedSuite(): LoadedSuite {
  writeFileSync(path.join(dir, 'suite.yaml'), SUITE_YAML, 'utf8');
  const fixturesDir = path.join(dir, 'fixtures');
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(path.join(fixturesDir, 'sample.txt'), 'FIXTURE-CONTENT-MARKER', 'utf8');
  return loadSuite(path.join(dir, 'suite.yaml'));
}

const VALID_RESPONSE = `cases:
  - id: proposed-edge-case
    label: negative
    input:
      prompt: "check this near-miss"
    checks:
      - not_contains: "DELIVERY"
  - id: proposed-format-case
    input:
      prompt: "check formatting"
    checks:
      - regex: "^VERDICT:"
`;

function scripted(responses: string[]): { transport: GenTransport; prompts: string[] } {
  const prompts: string[] = [];
  let i = 0;
  const transport: GenTransport = async (prompt) => {
    prompts.push(prompt);
    const next = responses[i++];
    if (next === undefined) throw new Error('scripted transport exhausted');
    return next;
  };
  return { transport, prompts };
}

describe('buildGenPrompt', () => {
  it('embeds suite cases, fixture excerpts, and the requested count', () => {
    const prompt = buildGenPrompt(loadedSuite(), 7);
    expect(prompt).toContain('Propose 7 NEW test cases');
    expect(prompt).toContain('existing-case');
    expect(prompt).toContain('FIXTURE-CONTENT-MARKER');
    expect(prompt).toContain('gen-target');
  });
});

describe('parseGenResponse', () => {
  it('parses a bare YAML document', () => {
    expect(parseGenResponse(VALID_RESPONSE)).toHaveLength(2);
  });

  it('parses a fenced YAML block', () => {
    const fenced = 'Here you go:\n```yaml\n' + VALID_RESPONSE + '\n```\nGood luck!';
    expect(parseGenResponse(fenced)).toHaveLength(2);
  });

  it('rejects invalid YAML, a missing cases key, and invalid case shapes', () => {
    expect(() => parseGenResponse('cases: [unclosed')).toThrow(GenError);
    expect(() => parseGenResponse('items:\n  - id: x')).toThrow(GenError);
    expect(() => parseGenResponse('cases:\n  - id: x\n    checks: []')).toThrow(
      /invalid suite|checks/i,
    );
  });
});

describe('generateDraftCases', () => {
  it('valid first response → cases returned with full audit trail', async () => {
    const { transport, prompts } = scripted([VALID_RESPONSE]);
    const result = await generateDraftCases(loadedSuite(), transport, 'fake-model', 5);
    expect(result.cases.map((c) => c.id)).toEqual(['proposed-edge-case', 'proposed-format-case']);
    expect(result.attempts).toHaveLength(1);
    expect(result.model).toBe('fake-model');
    expect(prompts).toHaveLength(1);
  });

  it('invalid then valid → bounded retry feeds the validation error back', async () => {
    const { transport, prompts } = scripted(['not yaml at all: [', VALID_RESPONSE]);
    const result = await generateDraftCases(loadedSuite(), transport, 'm', 5);
    expect(result.cases).toHaveLength(2);
    expect(result.attempts).toHaveLength(2);
    expect(prompts[1]).toContain('rejected with this validation error');
  });

  it('invalid twice → GenError (no unbounded retries)', async () => {
    const { transport, prompts } = scripted(['garbage: [', 'still garbage: [']);
    await expect(generateDraftCases(loadedSuite(), transport, 'm', 5)).rejects.toBeInstanceOf(
      GenError,
    );
    expect(prompts).toHaveLength(2);
  });

  it('drops proposals whose id collides with an existing case', async () => {
    const withDup = VALID_RESPONSE + `  - id: existing-case
    input:
      prompt: "dup"
    checks:
      - contains: "x"
`;
    const { transport } = scripted([withDup]);
    const result = await generateDraftCases(loadedSuite(), transport, 'm', 5);
    expect(result.cases.map((c) => c.id)).toEqual(['proposed-edge-case', 'proposed-format-case']);
    expect(result.droppedDuplicateIds).toEqual(['existing-case']);
  });

  it('all proposals duplicated → GenError', async () => {
    const onlyDup = `cases:
  - id: existing-case
    input:
      prompt: "dup"
    checks:
      - contains: "x"
`;
    const { transport } = scripted([onlyDup]);
    await expect(generateDraftCases(loadedSuite(), transport, 'm', 5)).rejects.toThrow(
      /collided/,
    );
  });

  it('NEVER touches the suite file', async () => {
    const loaded = loadedSuite();
    const before = readFileSync(path.join(dir, 'suite.yaml'), 'utf8');
    const { transport } = scripted([VALID_RESPONSE]);
    await generateDraftCases(loaded, transport, 'm', 5);
    expect(readFileSync(path.join(dir, 'suite.yaml'), 'utf8')).toBe(before);
  });
});

describe('renderDraft', () => {
  it('renders a review banner plus valid YAML that round-trips', async () => {
    const { transport } = scripted([VALID_RESPONSE]);
    const result = await generateDraftCases(loadedSuite(), transport, 'draft-model', 5);
    const draft = renderDraft(result, 'gen-target');
    expect(draft).toContain('DRAFT cases proposed by 7runs gen');
    expect(draft).toContain('NEVER adds cases to your suite automatically');
    expect(draft).toContain('draft-model');
    // The draft parses back into the same case list.
    expect(parseGenResponse(draft).map((c) => c.id)).toEqual([
      'proposed-edge-case',
      'proposed-format-case',
    ]);
  });
});

describe('parseTransport (--transport flag)', () => {
  it('defaults to messages when the flag is absent', () => {
    expect(parseTransport(undefined)).toBe('messages');
    expect(DEFAULT_GEN_TRANSPORT).toBe('messages');
  });

  it('accepts both valid transports', () => {
    expect(parseTransport('messages')).toBe('messages');
    expect(parseTransport('claude-agent')).toBe('claude-agent');
  });

  it('rejects an unknown transport with a UsageError', () => {
    expect(() => parseTransport('grpc')).toThrow(UsageError);
    expect(() => parseTransport('')).toThrow(UsageError);
  });
});
