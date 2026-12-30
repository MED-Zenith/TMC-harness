export const fccClaudeShTemplate = `#!/usr/bin/env bash

# Read prompt from stdin
PROMPT=$(cat)

if [ -z "$PROMPT" ]; then
  echo "NOOP: reason=Empty prompt received"
  exit 0
fi

# Find fcc-claude
FCC_CLAUDE=$(command -v fcc-claude)
if [ -z "$FCC_CLAUDE" ]; then
  if [ -f "$HOME/.local/bin/fcc-claude" ]; then
    FCC_CLAUDE="$HOME/.local/bin/fcc-claude"
  else
    echo "INVALID_AGENT_OUTPUT: reason=fcc-claude not found in PATH"
    exit 1
  fi
fi

# Temp files
TMP_DIR=$(mktemp -d)
PROMPT_FILE="$TMP_DIR/prompt.txt"
OUT_FILE="$TMP_DIR/out.jsonl"
ERR_FILE="$TMP_DIR/err.txt"

echo "$PROMPT" > "$PROMPT_FILE"

# Run fcc-claude
# An empty --tools value must not be used: the variadic flag drops the empty
# argument and fcc-claude aborts with "option '--tools <tools...>' argument
# missing", leaving tools enabled. A name matching no installed tool disables them.
"$FCC_CLAUDE" --print --output-format stream-json --verbose --no-session-persistence --tools __none__ < "$PROMPT_FILE" > "$OUT_FILE" 2> "$ERR_FILE"
EXIT_CODE=$?

# Fallback parsing with node or basic grep/sed if jq is missing
if command -v node >/dev/null; then
  COLLECTED_TEXT=$(node -e "
    const fs = require('fs');
    const lines = fs.readFileSync('$OUT_FILE', 'utf8').split('\\n').filter(Boolean);
    let assistantText = '';
    let resultText = '';
    for (const line of lines) {
      try {
        const json = JSON.parse(line);
        if (json.type === 'assistant' && json.message && json.message.content) {
          assistantText += json.message.content.filter(c => c.type === 'text').map(c => c.text).join('');
        } else if (json.type === 'content_block_delta' && json.delta && json.delta.text) {
          assistantText += json.delta.text;
        } else if (json.type === 'text' && json.text) {
          assistantText += json.text;
        } else if (json.type === 'result' && json.result) {
          resultText += json.result;
        }
      } catch (e) {}
    }
    console.log(resultText || assistantText);
  ")
else
  # Basic regex fallback
  COLLECTED_TEXT=$(grep -o '"text":"[^"]*"' "$OUT_FILE" | sed 's/"text":"\\(.*\\)"/\\1/' | tr -d '\\n')
fi

# Write debug log
DEBUG_DIR=".tmc/debug"
mkdir -p "$DEBUG_DIR"
DEBUG_FILE="$DEBUG_DIR/fcc-wrapper-debug.txt"
echo "--- OUT ---" > "$DEBUG_FILE"
cat "$OUT_FILE" >> "$DEBUG_FILE"
echo "--- ERR ---" >> "$DEBUG_FILE"
cat "$ERR_FILE" >> "$DEBUG_FILE"
echo "--- TEXT ---" >> "$DEBUG_FILE"
echo "$COLLECTED_TEXT" >> "$DEBUG_FILE"

if [ -z "$COLLECTED_TEXT" ]; then
  if [ $EXIT_CODE -ne 0 ]; then
    echo "INVALID_AGENT_OUTPUT: reason=fcc-claude failed with exit code $EXIT_CODE. Check .tmc/debug/fcc-wrapper-debug.txt"
  else
    echo "INVALID_AGENT_OUTPUT: reason=fcc-claude returned empty text output. Check .tmc/debug/fcc-wrapper-debug.txt"
  fi
  exit 1
fi

echo "$COLLECTED_TEXT"

# Cleanup
rm -rf "$TMP_DIR"
exit 0
`;
