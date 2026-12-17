param(
    [ValidateSet('Inspect','InstallDisabled','Enable','Disable','Run')][string]$Mode = 'Inspect',
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$CliPath,
    [string]$XmlFile,
    [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$name = 'RainTree-Office-Test-Backup'
foreach ($candidate in @($NodePath, $CliPath)) {
    if ($candidate -notmatch '^[a-zA-Z]:[\\/]' -or $candidate -match '["\r\n]') { throw 'Invalid runner path' }
    if ($Mode -notin @('Inspect','Disable') -and !(Test-Path -LiteralPath $candidate -PathType Leaf)) { throw 'Backup runner is missing' }
}
$node = [IO.Path]::GetFullPath($NodePath)
$cli = [IO.Path]::GetFullPath($CliPath)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$expectedArgs = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + (Join-Path $PSScriptRoot 'run-test-backup.ps1') + '" -NodePath "' + $node + '" -CliPath "' + $cli + '"'
function Assert-OwnedDefinition($definition) {
    if ($definition.RegistrationInfo.Description -ne 'Rain Tree isolated test backup; prepared disabled, no cloud writes or backup deletion.') { throw 'Unrecognized task owner marker' }
    $principalId = [string]$definition.Principal.UserId
    if ($principalId.StartsWith('S-1-')) { $principalSid = (New-Object System.Security.Principal.SecurityIdentifier($principalId)).Value }
    else { $principalSid = (New-Object System.Security.Principal.NTAccount($principalId)).Translate([System.Security.Principal.SecurityIdentifier]).Value }
    if ($principalSid -ne $identity.User.Value) { throw 'Task principal differs from current user' }
    if ($definition.Principal.LogonType -ne 3 -or $definition.Principal.RunLevel -ne 0) { throw 'Unexpected task privileges' }
    if ($definition.Actions.Count -ne 1 -or $definition.Actions.Item(1).Type -ne 0) { throw 'Unexpected task action' }
    $action = $definition.Actions.Item(1)
    if ($action.Path -ne (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -or $action.Arguments -cne $expectedArgs -or $action.WorkingDirectory -ne $project) { throw 'Task action does not match isolated backup wrapper' }
    if ($definition.Triggers.Count -ne 1 -or $definition.Triggers.Item(1).Type -ne 2 -or $definition.Triggers.Item(1).DaysInterval -ne 1 -or !$definition.Triggers.Item(1).Enabled -or $definition.Triggers.Item(1).StartBoundary -notmatch 'T03:00:00\+08:00$') { throw 'Unexpected task trigger' }
    $trigger = $definition.Triggers.Item(1)
    if ([string]$trigger.Repetition.Interval -ne '' -or [string]$trigger.Repetition.Duration -ne '' -or $trigger.Repetition.StopAtDurationEnd) { throw 'Unexpected repeated task trigger' }
    if ([string]$trigger.EndBoundary -ne '' -or [string]$trigger.ExecutionTimeLimit -ne '' -or [string]$trigger.RandomDelay -notin @('','PT0S')) { throw 'Unexpected optional trigger settings' }
    $settings = $definition.Settings
    if ($settings.MultipleInstances -ne 2 -or !$settings.StartWhenAvailable -or $settings.WakeToRun -or $settings.ExecutionTimeLimit -ne 'PT30M' -or !$settings.DisallowStartIfOnBatteries -or $settings.StopIfGoingOnBatteries) { throw 'Unexpected task execution settings' }
}
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
if ($Mode -eq 'InstallDisabled') {
    if (!$XmlFile -or [IO.Path]::GetExtension($XmlFile) -ne '.xml') { throw 'Prepared XML file required' }
    $definition = $service.NewTask(0)
    $definition.XmlText = [IO.File]::ReadAllText((Get-Item -LiteralPath $XmlFile).FullName)
    Assert-OwnedDefinition $definition
    if ($definition.Settings.Enabled) { throw 'Install requires a disabled definition' }
    if ($ValidateOnly) { @{ validated=$true; changed=$false; enabled=$false; name=$name } | ConvertTo-Json -Compress; exit 0 }
    $expectedDirectory = [IO.Path]::GetFullPath((Join-Path $project 'work\backup-task'))
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($XmlFile)) -ne $expectedDirectory) { throw 'Install only a definition in the project preparation directory' }
    # TASK_CREATE refuses an existing same-name task. No force/update overwrite.
    $task = $folder.RegisterTaskDefinition($name, $definition, 2, $identity.User.Value, $null, 3, $null)
} else {
    try { $task = $folder.GetTask($name) } catch {
        $cause = $_.Exception
        while ($cause.InnerException) { $cause = $cause.InnerException }
        if ($Mode -eq 'Inspect' -and $cause.HResult -eq -2147024894) { @{ installed=$false; name=$name; changed=$false } | ConvertTo-Json -Compress; exit 0 }
        throw
    }
    Assert-OwnedDefinition $task.Definition
    if (!$ValidateOnly) {
        if ($Mode -eq 'Enable') {
            foreach ($file in @('.env.test.local','.env.backup-test.local')) { if (!(Test-Path -LiteralPath (Join-Path $project $file) -PathType Leaf)) { throw 'Local private test configuration missing' } }
            $task.Enabled = $true
        } elseif ($Mode -eq 'Disable') { $task.Enabled = $false }
        elseif ($Mode -eq 'Run') {
            if (!$task.Enabled) { throw 'Run requires an explicitly enabled task' }
            $null = $task.Run($null)
        }
    }
}
Assert-OwnedDefinition $task.Definition
@{ installed=$true; name=$name; enabled=[bool]$task.Enabled; state=[int]$task.State; lastTaskResult=[long]$task.LastTaskResult; lastRun=$task.LastRunTime.ToString('o'); nextRun=$task.NextRunTime.ToString('o'); mode=$Mode; changed=(!$ValidateOnly -and $Mode -ne 'Inspect') } | ConvertTo-Json -Compress
