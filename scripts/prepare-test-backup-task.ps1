param(
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$CliPath,
    [string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
foreach ($candidate in @($NodePath, $CliPath)) {
    if ($candidate -notmatch '^[a-zA-Z]:[\\/]' -or $candidate -match '["\r\n]' -or !(Test-Path -LiteralPath $candidate -PathType Leaf)) { throw 'Invalid executable or CLI path' }
}
$node = (Get-Item -LiteralPath $NodePath).FullName
$cli = (Get-Item -LiteralPath $CliPath).FullName
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$definition = $service.NewTask(0)
$definition.RegistrationInfo.Description = 'Rain Tree isolated test backup; prepared disabled, no cloud writes or backup deletion.'
$definition.Principal.UserId = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$definition.Principal.LogonType = 3
$definition.Principal.RunLevel = 0
$definition.Settings.Enabled = $false
$definition.Settings.MultipleInstances = 2
$definition.Settings.StartWhenAvailable = $true
$definition.Settings.WakeToRun = $false
$definition.Settings.DisallowStartIfOnBatteries = $true
$definition.Settings.StopIfGoingOnBatteries = $false
$definition.Settings.ExecutionTimeLimit = 'PT30M'
$now = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$start = $now.Date.AddHours(3)
if ($start -le $now.DateTime) { $start = $start.AddDays(1) }
$trigger = $definition.Triggers.Create(2)
$trigger.DaysInterval = 1
$trigger.StartBoundary = $start.ToString("yyyy-MM-dd'T'HH:mm:ss", [Globalization.CultureInfo]::InvariantCulture) + '+08:00'
$trigger.Enabled = $true
$action = $definition.Actions.Create(0)
$action.Path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action.WorkingDirectory = $project
$wrapper = Join-Path $PSScriptRoot 'run-test-backup.ps1'
$action.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $wrapper + '" -NodePath "' + $node + '" -CliPath "' + $cli + '"'
if (!$OutputDirectory) { $OutputDirectory = Join-Path $project 'work\backup-task' }
[IO.Directory]::CreateDirectory($OutputDirectory) | Out-Null
$file = Join-Path $OutputDirectory ('disabled-task-' + [Guid]::NewGuid().ToString() + '.xml')
$stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try { $writer = New-Object IO.StreamWriter($stream, [Text.Encoding]::Unicode); $writer.Write($definition.XmlText); $writer.Dispose() } finally { $stream.Dispose() }
# Load into another unregistered definition to validate Windows' XML parser.
$validated = $service.NewTask(0)
$validated.XmlText = [IO.File]::ReadAllText($file, [Text.Encoding]::Unicode)
if ($validated.Settings.Enabled) { throw 'Prepared task must remain disabled' }
@{ xml=$file; registered=$false; enabled=$false; timeZone='Asia/Shanghai'; startBoundary=$trigger.StartBoundary; windowsDefinitionRoundTrip=$true } | ConvertTo-Json -Compress
