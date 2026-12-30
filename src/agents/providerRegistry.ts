import type { AgentAdapter } from './agentTypes.js';
import { MockAgentAdapter } from './mockAgentAdapter.js';
import { ShellAgentAdapter } from './shellAgentAdapter.js';
import { OpenRouterAgentAdapter } from './openRouterAgentAdapter.js';
import { LlamaCppAgentAdapter } from './llamaCppAgentAdapter.js';
import { FreepiAgentAdapter } from './freepiAgentAdapter.js';

class ProviderRegistry {
  private adapters: Map<string, AgentAdapter> = new Map();

  constructor() {
    // Register default providers
    this.register(new MockAgentAdapter());
    this.register(new ShellAgentAdapter('shell'));
    this.register(new ShellAgentAdapter('claude-code'));
    this.register(new ShellAgentAdapter('codex'));
    this.register(new ShellAgentAdapter('antigravity'));
    this.register(new ShellAgentAdapter('best-ai-agent'));
    this.register(new ShellAgentAdapter('generic'));
    this.register(new OpenRouterAgentAdapter());
    this.register(new LlamaCppAgentAdapter());
    this.register(new FreepiAgentAdapter());
  }

  register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.name.toLowerCase(), adapter);
  }

  get(name: string): AgentAdapter | undefined {
    return this.adapters.get(name.toLowerCase());
  }

  getAll(): AgentAdapter[] {
    return Array.from(this.adapters.values());
  }
}

export const providerRegistry = new ProviderRegistry();
