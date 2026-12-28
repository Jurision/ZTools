# Resolve only a real managed release, never a launcher supplied by an external backup.
function Get-ManagedRelease([string]$Releases, [string]$Executable) {
    $base = [IO.Path]::GetFullPath($Releases).TrimEnd('\') + '\'
    $file = [IO.Path]::GetFullPath($Executable)
    if (!$file.StartsWith($base,[StringComparison]::OrdinalIgnoreCase) -or
        $file.Substring($base.Length) -notmatch '^\d{8}-\d{6}\\win-unpacked\\ZTools\.exe$') { throw 'Invalid managed release' }
    $dir = Split-Path (Split-Path $file)
    foreach ($item in @($dir,(Split-Path $file),$file)) {
        if ((Get-Item -LiteralPath $item -ErrorAction Stop).LinkType) { throw 'Release link not allowed' }
    }
    return $dir
}

# During first migration only, bind rollback to an independently verified local twin.
function Get-LocalFallback([string]$Source,[string]$Releases) {
    $path = Join-Path $Releases ((Split-Path $Source -Leaf)+'\win-unpacked\ZTools.exe')
    $dest = Get-ManagedRelease $Releases $path
    $manifest = Join-Path $Source 'manifest.json'
    if ((Get-FileHash $manifest).Hash -ne (Get-FileHash (Join-Path $dest 'manifest.json')).Hash) {throw 'Fallback manifest mismatch'}
    foreach ($entry in (Get-Content $manifest -Raw | ConvertFrom-Json)) {
        $file = [IO.Path]::GetFullPath((Join-Path $dest $entry.path))
        if (!$file.StartsWith($dest+'\',[StringComparison]::OrdinalIgnoreCase) -or
            (Get-Item -LiteralPath $file).LinkType -or (Get-FileHash -LiteralPath $file).Hash -ne $entry.sha256) {throw 'Fallback bytes mismatch'}
    }
    return $path
}

# Require the intended host and a new readiness marker, not just a surviving GPU process.
function Test-StartupPhases([string[]]$Phases,[bool]$SearchRequired) {
    if ($Phases -contains 'main-exception' -or $Phases -contains 'renderer-gone' -or $Phases -contains 'exit') {
        throw 'Startup exception or renderer loss'
    }
    return ($Phases -contains 'ready' -and (!$SearchRequired -or $Phases -contains 'search-ready'))
}

function Wait-ManagedReady([int]$HostId,[string]$Executable,[string]$Log,[long]$Since,[bool]$RequireReady) {
    $observer = Join-Path (Split-Path $Executable) 'resources\app.asar.unpacked\out\main\RuntimeGuard.exe'
    $requireObserver = Test-Path -LiteralPath $observer
    $observerLog = Join-Path (Split-Path $Log) 'runtime-recovery.jsonl'
    $requireSearch = Test-Path -LiteralPath (Join-Path (Split-Path (Split-Path $Executable)) 'search-ready-v1.txt')
    for ($i=0;$i -lt 80;$i++) {
        $hostProcess = Get-Process -Id $HostId -ErrorAction SilentlyContinue
        if (!$hostProcess -or $hostProcess.Path -ine $Executable) { throw 'Managed host stopped during startup' }
        if ($i -ge 12) {
            if (!$RequireReady) { return }
            if (Test-Path -LiteralPath $Log) {
                $phases = @(Get-Content -LiteralPath $Log -Tail 32 | ForEach-Object {
                    $entry = $_ | ConvertFrom-Json -ErrorAction SilentlyContinue
                    if ($entry.pid -eq $HostId -and ([DateTimeOffset]$entry.at).ToUnixTimeMilliseconds() -ge $Since) { $entry.phase }
                })
                if (Test-StartupPhases $phases $requireSearch) {
                    if (!$requireObserver) { return }
                    # A previous release or an old PID must never satisfy today's readiness check.
                    if (Test-Path -LiteralPath $observerLog) {
                        $armed = Get-Content -LiteralPath $observerLog -Tail 16 | ForEach-Object {
                            $entry = $_ | ConvertFrom-Json -ErrorAction SilentlyContinue
                            if ($entry.pid -eq $HostId -and $entry.phase -eq 'armed' -and
                                ([DateTimeOffset]$entry.at).ToUnixTimeMilliseconds() -ge $Since) { $true }
                        }
                        if ($armed -and (Get-Process RuntimeGuard -ErrorAction SilentlyContinue |
                            Where-Object { $_.Path -eq $observer -and $_.SessionId -eq $hostProcess.SessionId })) { return }
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 500
    }
    throw 'Application initialization not confirmed'
}

# Repoint only managed shortcuts and startup. Never overwrite the live profile.
function Restore-ManagedRelease($Previous,[string]$Root,[string]$Releases,[string]$FailedExe,[string]$RunKey,[string]$Backup,[bool]$Changed) {
    $old = $Previous.releaseExe
    $dir = Get-ManagedRelease $Releases $old
    $current = @(Get-Process ZTools -ErrorAction SilentlyContinue)
    if ($current.Count -and !@($current | Where-Object Path -ne $FailedExe).Count) {
        Request-ManagedZToolsQuit $FailedExe
    }
    if (@(Get-Process ZTools -ErrorAction SilentlyContinue | Where-Object Path -ne $old).Count) { throw 'Another host is still running; recovery paused' }
    if ($Changed) {
        $priorLogin = (Get-Content -LiteralPath (Join-Path $Backup 'run-target.txt') -Raw).Trim()
        if ($priorLogin -notin @($old,('"'+$old+'"'),('"'+$old+'" --ztools-quiet-login'))) { throw 'Invalid prior login target' }
        if ((Get-ItemPropertyValue -LiteralPath $RunKey -Name 'top.z-tools') -notin @($priorLogin,$FailedExe,('"'+$FailedExe+'"'),('"'+$FailedExe+'" --ztools-quiet-login'))) { throw 'Startup changed externally' }
        $saved = Join-Path $Backup 'managed-shortcuts.json'
        if (Test-Path -LiteralPath $saved) {
            foreach ($entry in (Get-Content -LiteralPath $saved -Raw | ConvertFrom-Json)) {
                Copy-Item -LiteralPath $entry.backup -Destination $entry.path -Force
            }
        }
        & (Join-Path $PSScriptRoot 'panel-send-to.ps1') -Action Install -ReleaseExe $old -ReleasesRoot $Releases -PreviousExe $FailedExe
        Set-ItemProperty -LiteralPath $RunKey -Name 'top.z-tools' -Value $priorLogin
        Copy-Item -LiteralPath (Join-Path $Backup 'active-release.json') -Destination (Join-Path $Root '.local-work\active-release.json') -Force
        Set-Content -LiteralPath (Join-Path $Root '.local-work\latest-release.txt') -Value $dir
    }
    if (!(Get-Process ZTools -ErrorAction SilentlyContinue)) {
        $since = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $started = & (Join-Path $PSScriptRoot 'start-release-process.ps1') -Executable $old
        Wait-ManagedReady $started $old (Join-Path $env:USERPROFILE '.ztools\logs\runtime-lifecycle.jsonl') $since (Test-Path (Join-Path $dir 'ready-v1.txt'))
    }
}
