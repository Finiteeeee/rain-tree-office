param(
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$CliPath,
    [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$job = Join-Path $PSScriptRoot 'test-backup-job.js'
foreach ($candidate in @($NodePath, $CliPath, $job)) {
    if ($candidate -notmatch '^[a-zA-Z]:[\\/]' -or $candidate -match '["\r\n]' -or !(Test-Path -LiteralPath $candidate -PathType Leaf)) { throw 'Invalid backup runner path' }
}
if ($ValidateOnly) { @{ validated=$true; executed=$false; cloudAccess=$false } | ConvertTo-Json -Compress; exit 0 }
$env:CLOUDBASE_CLI_PATH = $CliPath
$env:NODE_OPTIONS = '--dns-result-order=ipv4first'
Push-Location -LiteralPath $project
try {
    $savedPreference = $ErrorActionPreference
    $global:LASTEXITCODE = $null
    try {
        # Windows PowerShell 5 represents redirected native stderr as ErrorRecord.
        # Capture it without turning a real Node exit code into a wrapper exception.
        $ErrorActionPreference = 'Continue'
        $lines = & $NodePath $job 2>&1
        $result = $LASTEXITCODE
    } finally { $ErrorActionPreference = $savedPreference }
    if ($null -eq $result) { $result = 1 }
    [IO.Directory]::CreateDirectory((Join-Path $project 'work')) | Out-Null
    $lines | ForEach-Object { $_.ToString() } | Set-Content -LiteralPath (Join-Path $project 'work\last-test-backup-task.log') -Encoding UTF8
    exit $result
} finally { Pop-Location }
