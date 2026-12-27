<#
Update existing managed shortcuts before the new process scans them, preserving recovery copies.
@param Links Explicit shortcut paths, never a directory traversal.
@param ReleaseExe New executable path.
@param ReleasesRoot Workspace release directory used to recognize managed old targets.
@param OriginalExe Previous official installation path.
@param BackupDirectory Existing activation backup directory.
@returns Paths of the managed shortcuts updated.
@throws File or COM failures; restored shortcuts retain their previous targets.
#>
function Set-ReleaseShortcuts {
    param([string[]]$Links, [string]$ReleaseExe, [string]$ReleasesRoot, [string]$OriginalExe, [string]$BackupDirectory,[string]$PreviousExe)
    if (!('ZToolsLink' -as [type])) { Add-Type -LiteralPath (Join-Path $PSScriptRoot '../../resources/WindowsLink.cs') }
    $OriginalExe = [ZToolsLink]::Canonical($OriginalExe)
    $ReleaseExe = [ZToolsLink]::Canonical($ReleaseExe)
    $managedRoot = [ZToolsLink]::Canonical($ReleasesRoot).TrimEnd('\') + '\'
    $saved = [Collections.Generic.List[object]]::new()
    try {
        foreach ($link in ($Links | Select-Object -Unique)) {
            if (!(Test-Path -LiteralPath $link)) { continue }
            try { $target = [ZToolsLink]::Read($link).TargetPath } catch { continue }
            if (!$target) { continue }
            if ($target -ine $OriginalExe -and (!$PreviousExe -or $target -ine $PreviousExe) -and !($target.StartsWith($managedRoot, [StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($target) -ieq 'ZTools.exe')) { continue }
            $copy = Join-Path $BackupDirectory ('managed-shortcut-' + $saved.Count + '.lnk')
            Copy-Item -LiteralPath $link -Destination $copy -ErrorAction Stop
            $saved.Add(@{path=$link;backup=$copy;target=$target})
            [ZToolsLink]::Save($link,$ReleaseExe,(Split-Path -Parent $ReleaseExe),$null,0,$null)
            if ([ZToolsLink]::Read($link).TargetPath -ine $ReleaseExe) { throw 'Shortcut target verification failed' }
        }
        ConvertTo-Json -InputObject @($saved.ToArray()) -Depth 3 | Set-Content -LiteralPath (Join-Path $BackupDirectory 'managed-shortcuts.json') -Encoding utf8
        return @($saved | ForEach-Object { $_.path })
    } catch {
        foreach ($record in $saved) { Copy-Item -LiteralPath $record.backup -Destination $record.path -Force }
        throw
    }
}

# Record exact earlier managed executables, not names or version patterns from unrelated apps.
# Prior startup receipts also survive project moves and directory junctions.
function Get-PreviousReleaseExecutables([string]$WorkRoot,[string]$Active,[object]$Previous) {
    $found = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $suffix = '\\\.local-work\\releases\\\d{8}-\d{6}\\win-unpacked\\' + [regex]::Escape([IO.Path]::GetFileName($Active)) + '$'
    $paths = @($Previous.releaseExe) + @($Previous.retiredExecutables)
    # Bootstrap pre-lineage installations from small state files only. Never open backup profiles.
    if (!$Previous.retiredExecutables) {
        $backups = Join-Path $WorkRoot 'backups'
        foreach ($dir in (Get-ChildItem -LiteralPath $backups -Directory -ErrorAction SilentlyContinue)) {
            if ($dir.Name -notmatch '^\d{8}-\d{6}$' -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            try {
                $state = Get-Content -LiteralPath (Join-Path $dir.FullName 'active-release.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
                $run = (Get-Content -LiteralPath (Join-Path $dir.FullName 'run-target.txt') -Raw -ErrorAction Stop).Trim() -replace ' --ztools-quiet-login$', ''; $run = $run.Trim('"')
                if ($state.releaseExe -eq $run) { $paths += $run }
            } catch { continue }
        }
    }
    foreach ($p in $paths) {
        if ($p -is [string] -and $p -ne $Active -and $p -match '^[a-z]:\\' -and $p -match $suffix) {
            $null = $found.Add($p)
        }
    }
    return @($found | Sort-Object)
}
