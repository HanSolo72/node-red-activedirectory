$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$testRoot = Join-Path $projectRoot '.local-test'
$runtime = Join-Path $testRoot 'runtime'
$settings = Join-Path $PSScriptRoot 'settings.cjs'
$red = Join-Path $projectRoot 'node_modules/node-red/red.js'
if (Get-NetTCPConnection -State Listen -LocalPort 18880 -ErrorAction SilentlyContinue) {
    throw 'Port 18880 is already occupied. Check the existing instance before starting another.'
}
if (!(Test-Path (Join-Path $runtime 'node_modules/@hansolo72/node-red-activedirectory/package.json'))) {
    throw 'Install the test TGZ into .local-test/runtime first; see tools/local-test/README.md.'
}
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$nodeExe = (Get-Command node.exe).Source
$arguments = @('--use-system-ca', ('"' + $red + '"'), '--userDir', ('"' + $runtime + '"'), '--settings', ('"' + $settings + '"'))
$previousCA = $env:NODE_EXTRA_CA_CERTS
$previousSystemCA = $env:NODE_USE_SYSTEM_CA
$previousTLSValidation = $env:NODE_TLS_REJECT_UNAUTHORIZED
try {
    & $nodeExe --use-system-ca --version
    if ($LASTEXITCODE -ne 0) { throw 'This test environment requires a Node.js LTS with --use-system-ca support.' }
    $env:NODE_EXTRA_CA_CERTS = $null
    $env:NODE_TLS_REJECT_UNAUTHORIZED = $null
    $env:NODE_USE_SYSTEM_CA = '1'
    $process = Start-Process -FilePath $nodeExe -ArgumentList $arguments -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'node-red.log') -RedirectStandardError (Join-Path $testRoot 'node-red-error.log')
} finally {
    $env:NODE_EXTRA_CA_CERTS = $previousCA
    $env:NODE_USE_SYSTEM_CA = $previousSystemCA
    $env:NODE_TLS_REJECT_UNAUTHORIZED = $previousTLSValidation
}
Set-Content -LiteralPath (Join-Path $testRoot 'node-red.pid') -Value $process.Id
Write-Output "Node-RED starting at http://127.0.0.1:18880/ (PID $($process.Id))"
