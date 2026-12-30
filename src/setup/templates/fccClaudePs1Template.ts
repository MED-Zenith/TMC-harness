export const fccClaudePs1Template = `
param (
  [Parameter(ValueFromPipeline=$true)]
  [string]$InputText
)

# Read all input from pipeline
$prompt = ""
if ($InputText) { $prompt += $InputText + "\`n" }
$inputIter = $input | Out-String
if ($inputIter) { $prompt += $inputIter }

$prompt = $prompt.Trim()
if ([string]::IsNullOrWhiteSpace($prompt)) {
    Write-Output "NOOP: reason=Empty prompt received"
    exit 0
}

# Find fcc-claude and resolve it to an absolute path string (Get-Command returns a
# CommandInfo object, not a path).
$fccClaude = $null
$fccCmd = Get-Command "fcc-claude" -ErrorAction SilentlyContinue
if ($fccCmd) { $fccClaude = $fccCmd.Source }
if (-not $fccClaude) {
    $fccClaudePath = Join-Path $env:USERPROFILE ".local\\bin\\fcc-claude.exe"
    if (Test-Path $fccClaudePath) {
        $fccClaude = $fccClaudePath
    } else {
        Write-Output "INVALID_AGENT_OUTPUT: reason=fcc-claude not found. Please install fcc-claude or add to PATH."
        exit 1
    }
}

# Create temp files
$tempDir = [System.IO.Path]::GetTempPath()
$promptFile = Join-Path $tempDir "tmc-prompt-$([guid]::NewGuid()).txt"
$outFile = Join-Path $tempDir "tmc-out-$([guid]::NewGuid()).jsonl"
$errFile = Join-Path $tempDir "tmc-err-$([guid]::NewGuid()).txt"

# Write prompt as UTF8 (No BOM)
$Utf8NoBomEncoding = New-Object System.Text.UTF8Encoding $False
[System.IO.File]::WriteAllText($promptFile, $prompt, $Utf8NoBomEncoding)

# Run fcc-claude. Two hard-won constraints:
#  1. An EMPTY --tools value must NOT be used. The variadic flag drops the empty
#     argument and fcc-claude aborts with "option '--tools <tools...>' argument
#     missing", which leaves tools ENABLED and the model emits tool-call markup
#     instead of a patch. A tool name matching nothing installed disables them.
#  2. The prompt is delivered by an OS-level file redirection, never by writing to
#     Process.StandardInput: when this script is itself spawned with a piped stdin,
#     the stream write handed fcc-claude an EMPTY user message ("you haven't shared
#     any task") even though the full prompt had been read and persisted.
# ArgumentList exists only on .NET Core, so Windows PowerShell 5.1 needs the
# Arguments string.
$fccArgs = '--print --output-format stream-json --verbose --no-session-persistence --tools __none__'
$redirectLine = '"' + $fccClaude + '" ' + $fccArgs + ' < "' + $promptFile + '" > "' + $outFile + '" 2> "' + $errFile + '"'

$processInfo = New-Object System.Diagnostics.ProcessStartInfo
$processInfo.FileName = "cmd.exe"
$processInfo.Arguments = '/d /s /c "' + $redirectLine + '"'
$processInfo.UseShellExecute = $false
$processInfo.CreateNoWindow = $true

$process = New-Object System.Diagnostics.Process
$process.StartInfo = $processInfo
$process.Start() | Out-Null
$process.WaitForExit()

$outStr = ""
if (Test-Path $outFile) { $outStr = [System.IO.File]::ReadAllText($outFile) }
$errStr = ""
if (Test-Path $errFile) { $errStr = [System.IO.File]::ReadAllText($errFile) }

# Parse output.
# This must be real JSON parsing, not regex scraping: a regex like
# "result":"(.*?)" stops at the first embedded escaped quote, so a perfectly valid
# patch such as [A.F1 +IF1 cond="a < 0" body="throw ..."] was truncated to
# "[A.F1 +IF1 cond=" and then rejected downstream as INVALID_OPCODE_SYNTAX.
$assistantParts = New-Object System.Collections.Generic.List[string]
$resultParts = New-Object System.Collections.Generic.List[string]

foreach ($line in (($outStr + "\`n" + $errStr) -split "\`r?\`n")) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $jsonStart = $line.IndexOf("{")
    if ($jsonStart -lt 0) { continue }
    try {
        $json = $line.Substring($jsonStart) | ConvertFrom-Json -ErrorAction Stop
        if ($json.type -eq "assistant" -and $json.message -and $json.message.content) {
            foreach ($part in @($json.message.content)) {
                if ($part.type -eq "text" -and $part.text) {
                    $assistantParts.Add([string]$part.text)
                }
            }
        }
        if ($json.type -eq "result" -and $json.result) {
            $resultParts.Add([string]$json.result)
        }
    } catch {
        # Non-JSON lines are ignored
    }
}

$collectedText = if ($resultParts.Count -gt 0) {
    ($resultParts -join "").Trim()
} else {
    ($assistantParts -join "").Trim()
}

# Debug log
$debugDir = Join-Path $PWD ".tmc\\debug"
if (-not (Test-Path $debugDir)) { New-Item -ItemType Directory -Path $debugDir | Out-Null }
$debugFile = Join-Path $debugDir "fcc-wrapper-debug.txt"
"--- OUT ---" | Out-File $debugFile
$outStr | Out-File $debugFile -Append
"--- ERR ---" | Out-File $debugFile -Append
$errStr | Out-File $debugFile -Append
"--- TEXT ---" | Out-File $debugFile -Append
$collectedText | Out-File $debugFile -Append

if ([string]::IsNullOrWhiteSpace($collectedText)) {
    if ($process.ExitCode -ne 0) {
        Write-Output "INVALID_AGENT_OUTPUT: reason=fcc-claude failed with exit code $($process.ExitCode). Check .tmc/debug/fcc-wrapper-debug.txt"
    } else {
        Write-Output "INVALID_AGENT_OUTPUT: reason=fcc-claude returned empty text output. Check .tmc/debug/fcc-wrapper-debug.txt"
    }
    exit 1
}

Write-Output $collectedText

# Cleanup
Remove-Item $promptFile -ErrorAction SilentlyContinue
Remove-Item $outFile -ErrorAction SilentlyContinue
Remove-Item $errFile -ErrorAction SilentlyContinue
exit 0
`;
