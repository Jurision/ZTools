param(
    [ValidateSet('Preview','Activate','Rollback','Official')] [string]$Action = 'Preview',
    [string]$ReleasePath,
    [switch]$SeedInstallHistory,
    [switch]$ManagedUpdate,
    [switch]$UseDevReleases,
    [string]$ArchiveRoot,
    [string]$InstalledExe = "$env:LOCALAPPDATA\Programs\ZTools\ZTools.exe"
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if ($UseDevReleases) { $root = (Resolve-Path (Join-Path $root '..\ZTools-dev')).Path }
. (Join-Path $PSScriptRoot 'recovery.ps1')
$recover = $false
$changed = $false
$rollingBack = $Action -eq 'Rollback'
if ($rollingBack) {
    $active = Get-Content -LiteralPath (Join-Path $root '.local-work\active-release.json') -Raw | ConvertFrom-Json
    if (!$active.previousExe -or $SeedInstallHistory -or $ReleasePath) { throw 'No verified previous target or incompatible rollback arguments' }
    $ReleasePath = Get-ManagedRelease (Join-Path $root '.local-work\releases') $active.previousExe
    $Action = 'Activate'
    $ManagedUpdate = $true
}
if ($ManagedUpdate -and ($Action -ne 'Activate' -or $SeedInstallHistory)) { throw 'Managed updates only support normal activation' }
$releases = [IO.Path]::GetFullPath((Join-Path $root '.local-work\releases')) + [IO.Path]::DirectorySeparatorChar
if (!$ReleasePath) { $ReleasePath = (Get-Content -LiteralPath (Join-Path $root '.local-work\latest-release.txt') -Raw).Trim() }
$release = [IO.Path]::GetFullPath($ReleasePath)
if (!$release.StartsWith($releases, [StringComparison]::OrdinalIgnoreCase)) { throw 'Release is outside this development workspace' }
$exe = Join-Path $release 'win-unpacked\ZTools.exe'
if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $InstalledExe)) { throw 'Release or original installation missing' }
# A one-time, explicitly reviewed migration is separate from the release and never bundled.
if ($SeedInstallHistory) {
    if ($Action -eq 'Rollback') { throw 'History import can only accompany a new local release' }
    $seed = Join-Path $root '.local-work\installation-events\install-history-seed-v1.json'
    $file = Get-Item -LiteralPath $seed
    if ($file.Length -gt 8388608 -or $file.LinkType) { throw 'Invalid installation history file' }
    $seedInfo = Get-Content -Raw -LiteralPath $seed -Encoding utf8 | ConvertFrom-Json
    if ($seedInfo.format -ne 1 -or !$seedInfo.records.Count -or $seedInfo.records.Count -gt 50000) { throw 'Invalid installation history format' }
    $seedDigest = (Get-FileHash -LiteralPath $seed -Algorithm SHA256).Hash
    Write-Output "Installation history prepared: $($seedInfo.records.Count) records (including existing applications)"
}
if ($Action -eq 'Preview') { Write-Output "Ready: $exe`nOriginal: $InstalledExe`nActivate requires ZTools to be closed. No automatic process termination."; return }
# Check the independent launch path before asking the previous instance to exit.
& (Join-Path $PSScriptRoot 'start-release-process.ps1') -Executable $exe -Probe
if (!$ManagedUpdate -and (Get-Process -Name ZTools -ErrorAction SilentlyContinue)) { throw 'Close ZTools normally first, so pending plugin data can be saved. No process was stopped.' }
try {
if ($Action -eq 'Activate') {
    $manifest = Get-Content -LiteralPath (Join-Path $release 'manifest.json') -Raw | ConvertFrom-Json
    foreach ($entry in $manifest) {
        $artifact = [IO.Path]::GetFullPath((Join-Path $release $entry.path))
        if (!$artifact.StartsWith($release + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid artifact path in release manifest' }
        if (!(Test-Path -LiteralPath $artifact) -or (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash -ne $entry.sha256) { throw "Release integrity check failed: $($entry.path)" }
    }
    if ($ManagedUpdate) {
        . (Join-Path $PSScriptRoot 'managed-update.ps1')
        $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
        $sourceRoot = $root
        $migration = !$UseDevReleases -and !(Test-Path (Join-Path $root '.local-work\active-release.json'))
        if ($migration) { $sourceRoot = (Resolve-Path (Join-Path $root '..\ZTools-dev')).Path }
        $sourceReleases = Join-Path $sourceRoot '.local-work\releases\'
        $sourceState = Join-Path $sourceRoot '.local-work\active-release.json'
        $previous = Get-Content -LiteralPath $sourceState -Raw | ConvertFrom-Json
        $previousExe = [IO.Path]::GetFullPath($previous.releaseExe)
        $runTarget = Get-ItemPropertyValue -LiteralPath $runKey -Name 'top.z-tools'
        if (!$previousExe.StartsWith($sourceReleases,[StringComparison]::OrdinalIgnoreCase) -or
            $runTarget -notin @($previousExe,('"'+$previousExe+'"'),('"'+$previousExe+'" --ztools-quiet-login')) -or $previousExe -eq $exe -or
            !($manifest.path -match '^win-unpacked[\\/]ZTools\.exe$') -or
            !($manifest.path -match '^win-unpacked[\\/]resources[\\/]app\.asar$') -or
            !($manifest.path -contains 'update-quit-v1.txt')) { throw 'Unexpected release or startup state' }
        $oldDir = Get-ManagedRelease $sourceReleases $previousExe
        $fallback = $previousExe
        if ($migration) { $fallback = Get-LocalFallback $oldDir $releases }
        $null = Get-ManagedRelease $releases $exe
        # Check fallback bytes before asking the current host to close.
        $priorFiles = Get-Content -LiteralPath (Join-Path $oldDir 'manifest.json') -Raw | ConvertFrom-Json
        foreach ($key in @('win-unpacked\ZTools.exe','win-unpacked\resources\app.asar','update-quit-v1.txt')) {
            $hash = ($priorFiles | Where-Object path -eq $key).sha256
            if (!$hash -or (Get-FileHash -LiteralPath (Join-Path $oldDir $key)).Hash -ne $hash) { throw 'Invalid previous installation' }
        }
        Request-ManagedZToolsQuit $previousExe
        $recover = $true
        if (Get-Process ZTools -ErrorAction SilentlyContinue) { throw 'ZTools still running' }
    }
    # Copy the closed profile once; keep the original app bytes untouched for rollback.
    $profile = Join-Path $env:USERPROFILE '.ztools'
    $backup = Join-Path $root ('.local-work\backups\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $backup -Force | Out-Null
    if (Test-Path -LiteralPath $profile) { Copy-Item -LiteralPath $profile -Destination (Join-Path $backup 'profile') -Recurse }
    if ($ManagedUpdate) {
        Test-ClosedProfileBackup $profile (Join-Path $backup 'profile')
        Copy-Item -LiteralPath $sourceState -Destination $backup
        Set-Content -LiteralPath (Join-Path $backup 'run-target.txt') -Value $runTarget
        if (Get-Process ZTools -ErrorAction SilentlyContinue) { throw 'ZTools reopened during backup' }
    }
    if ($SeedInstallHistory) {
        # The running host validates the ledger and consumes it only after a successful device write.
        $incoming = Join-Path $profile 'install-history-seed-v1.json'
        if (!(Test-Path -LiteralPath $incoming)) { [IO.File]::Copy($seed,$incoming,$false) }
        if ((Get-FileHash -LiteralPath $incoming -Algorithm SHA256).Hash -ne $seedDigest) {
            throw 'Conflicting installation history. Kept the existing file and did not start the release.'
        }
    }
    # Update managed launchers before starting; otherwise the first scan caches the old release target.
    . (Join-Path $PSScriptRoot 'release-shortcuts.ps1')
    $links = @(
        (Join-Path ([Environment]::GetFolderPath('Desktop')) 'ZTools.lnk'),
        (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'ZTools.lnk'),
        (Join-Path ([Environment]::GetFolderPath('Programs')) 'ZTools.lnk')
    )
    $changed = $true
    & (Join-Path $PSScriptRoot 'panel-send-to.ps1') -Action Install -ReleaseExe $exe -ReleasesRoot $releases -PreviousExe $previousExe
    $managedLinks = @(Set-ReleaseShortcuts -PreviousExe $previousExe -Links $links -ReleaseExe $exe -ReleasesRoot $releases -OriginalExe $InstalledExe -BackupDirectory $backup)
    $retired = @()
    if ($ManagedUpdate) {
        $retired = @(Get-PreviousReleaseExecutables (Join-Path $root '.local-work') $exe $previous)
    }
    @{previousExe=$fallback;originalExe=$InstalledExe;releaseExe=$exe;backup=$backup;managedLinks=$managedLinks;retiredExecutables=$retired;activatedAt=(Get-Date).ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root '.local-work\active-release.json') -Encoding utf8
    $since = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $newId = & (Join-Path $PSScriptRoot 'start-release-process.ps1') -Executable $exe
    if ($ManagedUpdate) {
        Wait-ManagedReady $newId $exe (Join-Path $profile 'logs\runtime-lifecycle.jsonl') $since ($manifest.path -contains 'ready-v1.txt')
        $live = @(Get-Process ZTools -ErrorAction SilentlyContinue)
        if (!$live.Count -or @($live | Where-Object { $_.Path -ne $exe }).Count) { throw 'New release did not remain running' }
        if ((Get-ItemPropertyValue -LiteralPath $runKey -Name 'top.z-tools') -notin @($runTarget,('"'+$exe+'"'),('"'+$exe+'" --ztools-quiet-login'))) { throw 'Startup target changed' }
        $loginTarget = ('"'+$exe+'"')
        if ($manifest.path -contains 'quiet-login-v1.txt') { $loginTarget += ' --ztools-quiet-login' }
        Set-ItemProperty -LiteralPath $runKey -Name 'top.z-tools' -Value $loginTarget
        if ((Get-ItemPropertyValue -LiteralPath $runKey -Name 'top.z-tools') -ne $loginTarget) { throw 'Startup verification failed' }
        Set-Content -LiteralPath (Join-Path $root '.local-work\latest-release.txt') -Value $release -Encoding utf8
        Write-Output "Managed update active: $exe. Profile backup: $backup"
        if(!$rollingBack){
            try{
                . "$PSScriptRoot/storage-maintain.ps1"
                Invoke-ReleaseRetention (Join-Path $root '.local-work') $ArchiveRoot
            }catch{Write-Warning "Storage audit stopped: $($_.Exception.Message)"}
        }
    } else {
        Write-Output "Started local release. Profile backup: $backup. Windows startup settings were not changed."
    }
} else {
    & (Join-Path $PSScriptRoot 'panel-send-to.ps1') -Action Remove -ReleaseExe $exe -ReleasesRoot $releases
    # Do not restore stale profile data automatically: newer user calculations must survive rollback.
    & (Join-Path $PSScriptRoot 'start-release-process.ps1') -Executable $InstalledExe | Out-Null
    Write-Output 'Started original installation; current user data retained. Profile backups are available for deliberate recovery only.'
}
} catch {
    $failure = $_
    if ($recover) {
        Restore-ManagedRelease $previous $sourceRoot $sourceReleases $exe $runKey $backup $changed
        if ($migration -and $changed) {
            $state = Join-Path $root '.local-work\active-release.json'
            if ((Test-Path $state) -and (Get-Content $state -Raw | ConvertFrom-Json).releaseExe -eq $exe) {
                Move-Item -LiteralPath $state -Destination (Join-Path $backup 'failed-state.json')
            }
        }
        Write-Warning 'Restored previous custom release, retained current profile.'
    }
    throw $failure
}
