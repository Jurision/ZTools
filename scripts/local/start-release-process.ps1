param(
    [Parameter(Mandatory)][string]$Executable,
    [switch]$Probe
)
$ErrorActionPreference = 'Stop'
$target = (Get-Item -LiteralPath $Executable).FullName
if ([IO.Path]::GetFileName($target) -ine 'ZTools.exe') { throw 'Invalid launcher name' }
# A hidden console still inherits its caller's job. Use the interactive desktop even
# when no folder windows are open. Never fall back to a session-owned child.
if (!('ZToolsDesktop' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ZToolsDesktop {
    // IShellWindows::FindWindowSW is hidden from automation. Preserve its native slot.
    [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Windows {
        void GetTypeInfoCount(); void GetTypeInfo(); void GetIDsOfNames(); void Invoke();
        void Count(); void Item(); void NewEnum(); void Register(); void RegisterPending();
        void Revoke(); void OnNavigate(); void OnActivated();
        void FindWindowSW(ref object location, ref object root, int kind, out int hwnd,
                          int flags, [MarshalAs(UnmanagedType.IDispatch)] out object desktop);
    }
    public static object Get() {
        object location = 0, root = null, desktop;
        int hwnd;
        var windows = (Windows)Activator.CreateInstance(Type.GetTypeFromCLSID(
            new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")));
        windows.FindWindowSW(ref location, ref root, 8, out hwnd, 1, out desktop);
        if (hwnd == 0 || desktop == null) throw new InvalidOperationException("No Windows desktop.");
        return desktop;
    }
}
'@
}
$desktop = [ZToolsDesktop]::Get()
$shell = $desktop.Document.Application
if (!$shell -or !$shell.PSObject.Methods['ShellExecute']) { throw 'Windows desktop unavailable' }
if ($Probe) { return }
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
function Get-ReleaseHost {
    Get-Process -Name ZTools -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -eq $session -and $_.Path -eq $target } |
        Sort-Object StartTime | Select-Object -First 1
}
if (Get-ReleaseHost) { throw 'Target already running' }
$folder = Split-Path $target
$flags = if (Test-Path -LiteralPath (Join-Path (Split-Path $folder) 'quiet-login-v1.txt')) { '--ztools-quiet-login' } else { '' }
$shell.ShellExecute($target, [string]$flags, $folder, 'open', 0)
# ShellExecute returns no process handle. Match the exact image in this logon session.
for ($i=0; $i -lt 100; $i++) {
    $candidate = Get-ReleaseHost
    if ($candidate) { return $candidate.Id }
    Start-Sleep -Milliseconds 100
}
throw 'Desktop did not start the requested ZTools release'
