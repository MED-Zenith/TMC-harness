export function getAgentConfigTemplate(shellCommand: string, shellArgs: string[]) {
  return {
    "defaultProvider": "shell",
    "timeoutMs": 600000,
    "agents": {
      "mock": {
        "type": "mock",
        "patch": "[A.F1.R1 expr=result]"
      },
      "shell": {
        "type": "shell",
        "command": shellCommand,
        "args": shellArgs,
        "inputMode": "stdin",
        "outputMode": "stdout",
        "promptWrapper": "claude-code"
      },
      "claude-code": {
        "type": "shell",
        "command": "claude",
        "args": ["--bare", "-p"],
        "inputMode": "stdin",
        "outputMode": "stdout",
        "promptWrapper": "claude-code"
      },
      "codex": {
        "type": "shell",
        "command": "codex",
        "args": [],
        "inputMode": "stdin",
        "outputMode": "stdout",
        "promptWrapper": "codex"
      },
      "antigravity": {
        "type": "shell",
        "command": "antigravity",
        "args": [],
        "inputMode": "stdin",
        "outputMode": "stdout",
        "promptWrapper": "antigravity"
      },
      "generic": {
        "type": "shell",
        "command": "node",
        "args": ["-e", "const fs=require('fs'); console.log(fs.readFileSync(0, 'utf-8'));"],
        "inputMode": "stdin",
        "outputMode": "stdout",
        "promptWrapper": "generic"
      }
    }
  };
}
