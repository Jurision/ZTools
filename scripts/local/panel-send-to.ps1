param(
    [Parameter(Mandatory)] [ValidateSet('Install','Remove')] [string]$Action,
    [Parameter(Mandatory)] [string]$ReleaseExe,
    [Parameter(Mandatory)] [string]$ReleasesRoot,
    [string]$Directory = [Environment]::GetFolderPath('SendTo')
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Directory -PathType Container)) { throw 'Windows SendTo folder unavailable' }
$shell = New-Object -ComObject WScript.Shell
$root = [IO.Path]::GetFullPath($ReleasesRoot).TrimEnd('\') + '\'
$flag = '--ztools-send-to-panel'
$available = $null
# Only update entries pointing to a managed ZTools build with the expected command.
foreach ($name in '超级面板.lnk','超级面板 (ZTools).lnk') {
    $file = Join-Path $Directory $name
    if (!(Test-Path -LiteralPath $file)) {
        if (!$available) { $available = $file }
        continue
    }
    $link = $shell.CreateShortcut($file)
    if ($link.Arguments -cne $flag -or !$link.TargetPath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($link.TargetPath) -ine 'ZTools.exe') { continue }
    if ($Action -eq 'Remove') { Remove-Item -LiteralPath $file; continue }
    $available = $file
    break
}
if ($Action -eq 'Remove') { return }
if (!$available) { throw 'Both SendTo names are already used by other items.' }
$link = $shell.CreateShortcut($available)
$link.TargetPath = $ReleaseExe
$link.WorkingDirectory = Split-Path -Parent $ReleaseExe
$link.IconLocation = $ReleaseExe + ',0'
$link.Arguments = $flag
$link.Description = '将选中项目添加到 ZTools 超级面板'
$link.Save()
$check = $shell.CreateShortcut($available)
if ($check.TargetPath -ine $ReleaseExe -or $check.Arguments -cne $flag) { throw 'Failed to verify Explorer SendTo shortcut' }
