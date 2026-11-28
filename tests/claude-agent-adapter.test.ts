import { describe, expect, it } from 'vitest';
import { parseSubagentFile, ClaudeAgentAdapter } from '../src/adapters/claude-agent.js';
import { AdapterError } from '../src/errors.js';

const VALID = `---
name: order-classifier
description: Classifies pickup and delivery orders
tools: Read, Grep
model: claude-sonnet-5
---
Classify each order by its fulfillment method.
Respond with METHOD: DELIVERY or METHOD: PICKUP.`;

describe('parseSubagentFile', () => {
  it('parses frontmatter and prompt body', () => {
    const agent = parseSubagentFile(VALID, 'a.md');
    expect(agent.name).toBe('order-classifier');
    expect(agent.description).toBe('Classifies pickup and delivery orders');
    expect(agent.tools).toEqual(['Read', 'Grep']);
    expect(agent.model).toBe('claude-sonnet-5');
    expect(agent.prompt).toContain('Classify each order');
  });

  it('accepts tools as a YAML list', () => {
    const md = `---\nname: a\ndescription: d\ntools:\n  - Read\n  - Bash\n---\nprompt body`;
    expect(parseSubagentFile(md, 'a.md').tools).toEqual(['Read', 'Bash']);
  });

  it('omits tools/model when absent', () => {
    const md = `---\nname: a\ndescription: d\n---\nprompt body`;
    const agent = parseSubagentFile(md, 'a.md');
    expect(agent.tools).toBeUndefined();
    expect(agent.model).toBeUndefined();
  });

  it('rejects a file without frontmatter', () => {
    expect(() => parseSubagentFile('just a prompt', 'a.md')).toThrow(AdapterError);
  });

  it('rejects missing name', () => {
    expect(() => parseSubagentFile('---\ndescription: d\n---\nbody', 'a.md')).toThrow(
      /missing 'name'/,
    );
  });

  it('rejects an empty prompt body', () => {
    expect(() => parseSubagentFile('---\nname: a\n---\n   ', 'a.md')).toThrow(/empty prompt body/);
  });

  it('rejects invalid frontmatter YAML', () => {
    expect(() => parseSubagentFile('---\nname: [unclosed\n---\nbody', 'a.md')).toThrow(
      AdapterError,
    );
  });
});

describe('ClaudeAgentAdapter.prepare', () => {
  it('throws AdapterError for a missing agent file', async () => {
    const adapter = new ClaudeAgentAdapter({
      type: 'claude-agent',
      agent: 'does/not/exist-7runs.md',
    });
    await expect(adapter.prepare()).rejects.toBeInstanceOf(AdapterError);
  });
});
