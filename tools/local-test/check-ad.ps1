param([switch]$WithCredentials)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$previousCA = $env:NODE_EXTRA_CA_CERTS
$previousSystemCA = $env:NODE_USE_SYSTEM_CA
$previousTLSValidation = $env:NODE_TLS_REJECT_UNAUTHORIZED
$previousUsername = $env:AD_TEST_USERNAME
$previousPassword = $env:AD_TEST_PASSWORD
try {
    $env:NODE_EXTRA_CA_CERTS = $null
    $env:NODE_TLS_REJECT_UNAUTHORIZED = $null
    $env:NODE_USE_SYSTEM_CA = '1'
    if ($WithCredentials) {
        $credential = Get-Credential -Message 'Read-only AD test: enter a dedicated test account (UPN).'
        if (!$credential) { throw 'No test credentials supplied.' }
        $env:AD_TEST_USERNAME = $credential.UserName
        $env:AD_TEST_PASSWORD = $credential.GetNetworkCredential().Password
    }
    & node --use-system-ca (Join-Path $PSScriptRoot 'check-ad.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'AD check failed; see output above.' }
} finally {
    $env:NODE_EXTRA_CA_CERTS = $previousCA
    $env:NODE_USE_SYSTEM_CA = $previousSystemCA
    $env:NODE_TLS_REJECT_UNAUTHORIZED = $previousTLSValidation
    $env:AD_TEST_USERNAME = $previousUsername
    $env:AD_TEST_PASSWORD = $previousPassword
    $credential = $null
}
