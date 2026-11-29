$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$pidFile = Join-Path $projectRoot '.local-test/node-red.pid'
if (!(Test-Path $pidFile)) { Write-Output 'No recorded local test process.'; exit 0 }
$testProcessId = [int](Get-Content -LiteralPath $pidFile)
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $testProcessId"
$settings = Join-Path $PSScriptRoot 'settings.cjs'
if ($process) {
    if ($process.Name -ne 'node.exe' -or !$process.CommandLine.Contains($settings)) {
        throw 'Recorded PID does not belong to this test instance; refusing to stop it.'
    }
    Stop-Process -Id $testProcessId
}
Remove-Item -LiteralPath $pidFile
Write-Output 'Local Node-RED test instance stopped.'
