import type { AdapterConfig } from '../core/suite.js';
import type { Adapter } from './types.js';
import { ShellAdapter } from './shell.js';
import { ClaudeAgentAdapter } from './claude-agent.js';
import { CommandAdapter } from './command.js';
import { HttpAdapter } from './http.js';

export type {
  Adapter,
  AdapterErrorInfo,
  AdapterInput,
  AdapterStatus,
  InvokeContext,
  InvokeResult,
  TokenUsage,
} from './types.js';

/** Construct the adapter described by a validated suite's `adapter` config. */
export function createAdapter(config: AdapterConfig): Adapter {
  switch (config.type) {
    case 'shell':
      return new ShellAdapter(config);
    case 'claude-agent':
      return new ClaudeAgentAdapter(config);
    case 'command':
      return new CommandAdapter(config);
    case 'http':
      return new HttpAdapter(config);
    default: {
      // Exhaustiveness guard: the discriminated union has no other members.
      const exhaustive: never = config;
      throw new Error(`unsupported adapter type: ${String(exhaustive)}`);
    }
  }
}
