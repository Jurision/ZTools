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
