param(
    [Parameter(Mandatory)] [ValidateSet('Install','Remove')] [string]$Action,
    [Parameter(Mandatory)] [string]$ReleaseExe,
    [Parameter(Mandatory)] [string]$ReleasesRoot,
    [string]$PreviousExe,
    [string]$Directory = [Environment]::GetFolderPath('SendTo')
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Directory -PathType Container)) { throw 'Windows SendTo folder unavailable' }
if (!('ZToolsLink' -as [type])) { Add-Type -LiteralPath (Join-Path $PSScriptRoot '../../resources/WindowsLink.cs') }
$ReleaseExe = [ZToolsLink]::Canonical($ReleaseExe)
$root = [ZToolsLink]::Canonical($ReleasesRoot).TrimEnd('\') + '\'
$flag = '--ztools-send-to-panel'
$available = $null
# Only update entries pointing to a managed ZTools build with the expected command.
foreach ($name in '超级面板.lnk','超级面板 (ZTools).lnk') {
    $file = Join-Path $Directory $name
    if (!(Test-Path -LiteralPath $file)) {
        if (!$available) { $available = $file }
        continue
    }
    try { $link = [ZToolsLink]::Read($file) } catch { continue }
    if ($link.Arguments -cne $flag -or (!$link.TargetPath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -and (!$PreviousExe -or $link.TargetPath -ine $PreviousExe)) -or [IO.Path]::GetFileName($link.TargetPath) -ine 'ZTools.exe') { continue }
    if ($Action -eq 'Remove') { Remove-Item -LiteralPath $file; continue }
    $available = $file
    break
}
if ($Action -eq 'Remove') { return }
if (!$available) { throw 'Both SendTo names are already used by other items.' }
[ZToolsLink]::Save($available,$ReleaseExe,(Split-Path -Parent $ReleaseExe),$flag,0,'将选中项目添加到 ZTools 超级面板')
$check = [ZToolsLink]::Read($available)
if ($check.TargetPath -ine $ReleaseExe -or $check.Arguments -cne $flag) { throw 'Failed to verify Explorer SendTo shortcut' }
