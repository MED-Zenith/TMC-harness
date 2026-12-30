import type { AgentAdapter, AgentRunInput, AgentRunResult } from './agentTypes.js';
import { loadAgentConfig } from './agentAdapter.js';
import { parseAgentOutput } from './agentOutputParser.js';

export class MockAgentAdapter implements AgentAdapter {
  name = 'mock';

  async isAvailable(cwd: string): Promise<boolean> {
    return true;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const config = await loadAgentConfig(input.cwd);
    const mockConfig = config.agents?.['mock'] || { type: 'mock' };
    let rawOutput = mockConfig.patch || '[A1.F1.R1 expr=result]';

    // Customize behavior based on the task description to help with testing
    const taskLower = input.task.toLowerCase();
    if (taskLower.includes('noop')) {
      rawOutput = 'NOOP: reason=Simulated noop from task name';
    } else if (taskLower.includes('explain')) {
      rawOutput = 'EXPLAIN: reason=Simulated explain from task name';
    } else if (taskLower.includes('invalid ts') || taskLower.includes('invalid typescript')) {
      rawOutput = `export function test() {\n  return "invalid";\n}`;
    }

    const parsed = parseAgentOutput(rawOutput);

    return {
      provider: this.name,
      status: 'success',
      rawOutput,
      parsed
    };
  }
}
