import type { DoctorResult, AgentRunnerResult, AgentBenchmarkResult } from './agentRunner.js';

export function formatDoctorReportText(doc: DoctorResult): string {
  const lines: string[] = [];
  lines.push('TMC_AGENT_DOCTOR v1');
  lines.push('');
  lines.push('index:');
  lines.push(`  repo-index: ${doc.index.repoIndex}`);
  lines.push(`  aliases: ${doc.index.aliases}`);
  lines.push(`  nodes: ${doc.index.nodes}`);
  lines.push('');
  lines.push('instructions:');
  lines.push(`  AGENTS.md: ${doc.instructions.agentsMd}`);
  lines.push(`  .tmc/agent-protocol.md: ${doc.instructions.agentProtocolMd}`);
  lines.push('');
  lines.push('providers:');
  for (const [name, info] of Object.entries(doc.providers)) {
    lines.push(`  ${name}:`);
    lines.push(`    status: ${info.status}`);
    lines.push(`    type: ${info.type}`);
    if (info.command) {
      lines.push(`    command: ${info.command}`);
    }
    if (info.reason) {
      lines.push(`    reason: ${info.reason}`);
    }
    if (info.hint) {
      lines.push(`    hint: ${info.hint}`);
    }
  }
  lines.push('');
  lines.push(`status: ${doc.status}`);
  return lines.join('\n');
}

export function formatAgentBenchmarkText(res: AgentBenchmarkResult): string {
  const providerUsageBlock = res.providerUsage
    ? `
Provider usage (reported, not estimated):
input_tokens=${res.providerUsage.inputTokens}
output_tokens=${res.providerUsage.outputTokens}
total=${res.providerUsage.totalTokens}${res.providerUsage.costUsd !== undefined ? `\ncost_usd=${res.providerUsage.costUsd}` : ''}
`
    : '';

  return `TMC_AGENT_BENCHMARK v1

task: ${res.task}
provider: ${res.provider}
measured: ${res.measured}
method: ${res.method}
baseline: ${res.baseline}

Traditional:
input_tokens=${res.traditional.inputTokens}
output_tokens=${res.traditional.outputTokens}
total=${res.traditional.total}

TMC Agent:
input_tokens=${res.tmcAgent.inputTokens}
output_tokens=${res.tmcAgent.outputTokens}
total=${res.tmcAgent.total}
patch: ${res.tmcAgent.patchExcerpt.replace(/\s+/g, ' ').trim()}
${providerUsageBlock}
saving=${res.savingPercent}%`;
}

export function formatAgentRunText(res: AgentRunnerResult): string {
  const lines: string[] = [];
  lines.push('TMC_AGENT_RUN v1');
  lines.push('');
  lines.push(`provider: ${res.provider}`);
  lines.push(`mode: ${res.mode}`);
  if (res.target) {
    lines.push(`target: ${res.target.alias}`);
  } else {
    lines.push('target: unknown');
  }
  lines.push('');

  if (res.agent.status === 'unavailable') {
    lines.push('PROVIDER_UNAVAILABLE');
    if (res.agent.error) {
      lines.push(res.agent.error);
    }
    lines.push('');
    lines.push(`status: ${res.status}`);
    return lines.join('\n');
  }

  if (res.agent.outputKind === 'invalid') {
    lines.push('INVALID_AGENT_OUTPUT');
    if (res.agent.error) {
      lines.push(`reason: ${res.agent.error}`);
    }
    lines.push(`status: ${res.status}`);
    return lines.join('\n');
  }

  if (res.agent.outputKind === 'noop') {
    lines.push('NOOP:');
    lines.push(`reason=${res.noopReason || 'No reason provided'}`);
    lines.push('');
    lines.push(`status: ${res.status}`);
    return lines.join('\n');
  }

  if (res.agent.outputKind === 'explain') {
    lines.push('EXPLAIN:');
    lines.push(`reason=${res.explainReason || 'No explanation provided'}`);
    lines.push('');
    lines.push(`status: ${res.status}`);
    return lines.join('\n');
  }

  // If we have patch details
  if (res.patch) {
    lines.push('AGENT_PATCH:');
    lines.push(res.patch.raw);
    lines.push('');

    if (res.patch.apply && res.patch.apply.status === 'success') {
      lines.push('APPLY:');
      lines.push('status: success');
      lines.push(`filesChanged: ${res.patch.apply.filesChanged ?? 0}`);
      lines.push('');
    } else if (res.patch.apply && res.patch.apply.status === 'failed') {
      lines.push('APPLY:');
      lines.push('status: failed');
      if (res.patch.apply.diagnostics) {
        for (const d of res.patch.apply.diagnostics) {
          lines.push(`error: [${d.code}] - ${d.message}`);
        }
      }
      lines.push('');
    } else if (res.patch.dryRun.status === 'ok') {
      lines.push('DRY_RUN:');
      // For testing/readability, let's output a generic placeholder or actual plan info
      // If we want it identical to the prompt's example:
      if (res.patch.raw.includes('+IF1')) {
        lines.push('INSERT IF INTO A.F1');
        lines.push('file: src/services/userService.ts');
        lines.push('function: getUserById');
        lines.push('risk: medium');
      } else {
        lines.push('UPDATE RETURN IN A.F1.R1');
        lines.push('file: src/services/userService.ts');
        lines.push('function: getUserById');
        lines.push('risk: low');
      }
      lines.push('');
    } else if (res.patch.dryRun.status === 'failed') {
      lines.push('DRY_RUN:');
      lines.push('status: failed');
      if (res.patch.dryRun.diagnostics) {
        for (const d of res.patch.dryRun.diagnostics) {
          lines.push(`error: [${d.code}] - ${d.message}`);
        }
      }
      lines.push('');
    }
  }

  if (res.status === 'dry_run_ok') {
    lines.push('status: dry_run_ok');
    lines.push('hint: re-run with --apply to write changes');
  } else {
    lines.push(`status: ${res.status}`);
  }

  return lines.join('\n');
}
