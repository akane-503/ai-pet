# T-042 panel entrance motion evidence run: offscreen Electron + real menu item + frame captures.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/run-panel-motion-proof.ps1 -Label before
# Optional: -Reduced (forces prefers-reduced-motion); -OutDir <dir>.
param(
  [string]$Label = 'run',
  [string]$OutDir = '',
  [switch]$Reduced
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) { throw "Electron not found: $electron" }
if (-not $OutDir) {
  $OutDir = Join-Path $env:TEMP ("aipet-panel-motion-" + $Label + "-" + (Get-Date -Format 'yyyyMMddHHmmss'))
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# Isolated config: PM on, handoff/model API off, pet rail off; no first-run wizard or external scans.
$config = [ordered]@{
  components = [ordered]@{ modelApi = $false; handoff = $false; pm = $true }
  features = [ordered]@{ handoff = $false }
  setupWizardDone = $true
  firstRunDone = $true
  quotaOnboardingDone = $true
  appearance = [ordered]@{
    charRailMode = 'off'; alwaysOnTop = $false; snapScreen = $false; snapWindows = $false
    bubbleOn = $false; quipsOn = $false; opacity = 0
  }
  notify = [ordered]@{ toast = $false; bubble = $false; alertMode = 'quiet'; quietHours = '00:00-23:59' }
}
$config | ConvertTo-Json -Depth 8 | Set-Content -Encoding ASCII (Join-Path $OutDir 'config.json')

$oldScript = $env:AIPET_DEBUG_SCRIPT
$oldLabel = $env:AIPET_PROOF_LABEL
$oldDir = $env:AIPET_PROOF_DIR
try {
  $env:AIPET_DEBUG_SCRIPT = Join-Path $root 'scripts\proof-panel-motion.js'
  $env:AIPET_PROOF_LABEL = $Label
  $env:AIPET_PROOF_DIR = $OutDir
  $arguments = @('.', "--data-dir=$OutDir")
  if ($Reduced) { $arguments += '--force-prefers-reduced-motion' }
  Write-Host "launch label=$Label reduced=$([bool]$Reduced) out=$OutDir"
  $process = Start-Process -FilePath $electron -ArgumentList $arguments -WorkingDirectory $root -PassThru -WindowStyle Hidden
  if (-not $process.WaitForExit(90000)) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    throw 'proof run timed out (90s)'
  }
} finally {
  $env:AIPET_DEBUG_SCRIPT = $oldScript
  $env:AIPET_PROOF_LABEL = $oldLabel
  $env:AIPET_PROOF_DIR = $oldDir
}

$reportPath = Join-Path $OutDir 'report.json'
if (-not (Test-Path $reportPath)) { throw "report missing: $reportPath" }
$report = [System.IO.File]::ReadAllText($reportPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$summary = $report.summary
Write-Host ''
Write-Host "exit=$($process.ExitCode) report=$reportPath"
if ($report.error) { Write-Host "ERROR: $($report.error)" }
if ($summary) {
  Write-Host ("first visible width={0} at={1}ms timeline={2}" -f $summary.firstVisibleWidth, $summary.firstVisibleAt, ($summary.firstWidthTimeline -join ' -> '))
  Write-Host ("second visible width={0} timeline={1}" -f $summary.secondVisibleWidth, ($summary.secondWidthTimeline -join ' -> '))
  Write-Host ("manual toggle timeline={0} collapsed={1}" -f ($summary.manualWidthTimeline -join ' -> '), $summary.manualCollapsedWidth)
  Write-Host ("size messages first={0} second={1} repeat={2} click-window={3}" -f $summary.firstSizeMessages, $summary.secondSizeMessages, $summary.repeatSizeMessages, $summary.repeatSizeMessagesWithin700)
  Write-Host ("repeat animation starts delta={0} messages={1}" -f $summary.repeatAnimationStartsDelta, (($summary.repeatMessages | Select-Object -Unique) -join ' | '))
  Write-Host ("focused={0} escapeClosed={1} blurClosed={2} reducedMotion={3}" -f $summary.focusedWhileOpen, $summary.escapeClosed, $summary.blurClosed, $summary.reducedMotionFlag)
}
Write-Host "frames=$((Get-ChildItem (Join-Path $OutDir 'frames') -Filter '*.png' -ErrorAction SilentlyContinue).Count)"
Write-Host "out=$OutDir"
