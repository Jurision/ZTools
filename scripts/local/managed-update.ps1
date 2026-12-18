# Get-Process may report a null ExitCode for a host started by a previous shell.
# Trust only a fresh, complete normal shutdown sequence for the exact same PID.
function Test-ManagedHostExit([string]$LogFile, [int]$HostId, [long]$SinceMs) {
    if (!(Test-Path -LiteralPath $LogFile -PathType Leaf)) { return $false }
    $records = @(Get-Content -LiteralPath $LogFile -Tail 16 | ForEach-Object {
        $row = $_ | ConvertFrom-Json -ErrorAction Stop
        if ($row.pid -eq $HostId -and ([DateTimeOffset]$row.at).ToUnixTimeMilliseconds() -ge $SinceMs) { $row }
    })
    return ($records.Count -ge 4 -and
        ($records[-4..-1].phase -join ',') -eq 'quit-requested,listeners-stopped,will-quit,exit' -and
        $null -ne $records[-1].exitCode -and $records[-1].exitCode -eq 0)
}

# Used only by explicit managed activations. Do not send update flags to legacy launchers.
function Request-ManagedZToolsQuit([string]$ActiveExe) {
    $instances = @(Get-CimInstance Win32_Process -Filter "Name='ZTools.exe'")
    if (!$instances.Count) { return }
    if (@($instances | Where-Object { $_.ExecutablePath -ne $ActiveExe }).Count) { throw 'Different ZTools installation running' }
    $hosts = @($instances | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type=' })
    if ($hosts.Count -ne 1) { throw 'Cannot identify a single ZTools host' }
    $target = Get-Process -Id $hosts[0].ProcessId
    $marker = Join-Path (Split-Path (Split-Path $ActiveExe)) 'update-quit-v1.txt'
    if (!(Test-Path -LiteralPath $marker) -or (Get-Content -Raw $marker).Trim() -ne '1') {
        throw 'The active version needs one normal tray exit before migrating to managed updates.'
    }
    if ($target.Path -ne $ActiveExe) { throw 'Active host changed' }
    $sinceMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $token = '--ztools-update-quit=' + $target.Id + ':' + $sinceMs
    $request = Start-Process -FilePath $ActiveExe -ArgumentList $token -WorkingDirectory (Split-Path $ActiveExe) -WindowStyle Hidden -PassThru
    if (!$request.WaitForExit(12000) -or $request.ExitCode -ne 0) { throw 'Update request failed' }
    if (!$target.WaitForExit(18000)) { throw 'Application busy or quit incomplete. Nothing was forced.' }
    if ($null -eq $target.ExitCode) {
        $logFile = Join-Path $env:USERPROFILE '.ztools\logs\runtime-lifecycle.jsonl'
        if (!(Test-ManagedHostExit $logFile $target.Id $sinceMs)) { throw 'No fresh normal shutdown record' }
    } elseif ($target.ExitCode -ne 0) { throw 'Abnormal host exit' }
    for ($i=0; $i -lt 30 -and (Get-Process ZTools -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 200 }
}

# Check every copied file against the closed profile before changing launchers.
function Test-ClosedProfileBackup([string]$Source, [string]$Copy) {
    $files = @(Get-ChildItem -LiteralPath $Source -File -Recurse -Force)
    if (!$files.Count) { throw 'Profile is empty' }
    foreach ($file in $files) {
        $relative = [IO.Path]::GetRelativePath($Source,$file.FullName)
        $other = Join-Path $Copy $relative
        if (!(Test-Path -LiteralPath $other -PathType Leaf) -or
            (Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $other).Hash) { throw "Backup mismatch: $relative" }
    }
    Write-Output "Verified $($files.Count) profile files"
}
