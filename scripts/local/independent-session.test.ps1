# Interactive Windows session only. Never starts the installed application.
$ErrorActionPreference = 'Stop'
$dir = Join-Path (Resolve-Path "$PSScriptRoot\../../.local-work").Path ('ZTools-session-' + [Guid]::NewGuid())
$bin = Join-Path $dir 'resources\app.asar.unpacked\out\main'
New-Item -ItemType Directory -Path $bin | Out-Null
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FixtureJob {
    [DllImport("kernel32.dll")] public static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inside);
    [DllImport("kernel32.dll")] public static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr job);
}
'@
try {
    Set-Content "$dir\fixture.cs" @'
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
class Host {
    static int Main() {
        if(Environment.GetEnvironmentVariable("ZTOOLS_RECOVERED")=="1"){
            File.WriteAllText("recovered","yes");
            return 0;
        }
        var info = new ProcessStartInfo(@"resources\app.asar.unpacked\out\main\RuntimeGuard.exe",
            Process.GetCurrentProcess().Id+" \""+Environment.CurrentDirectory+"\"");
        info.UseShellExecute=false;
        info.RedirectStandardInput=true;
        info.CreateNoWindow=true;
        using(var guard=Process.Start(info)){
            File.WriteAllText("guard",guard.Id.ToString());
            for(int i=0;i<900&&!File.Exists("finish");i++) Thread.Sleep(50);
            return 29;
        }
    }
}
'@
    $compiler = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    & $compiler /nologo /target:winexe "/out:$dir\ZTools.exe" "$dir\fixture.cs"
    if ($LASTEXITCODE) { throw 'Host compile failed' }
    & $compiler /nologo /target:winexe "/out:$bin\RuntimeGuard.exe" "$PSScriptRoot\RuntimeGuard.cs"
    if ($LASTEXITCODE) { throw 'Observer compile failed' }
    Copy-Item "$PSScriptRoot\start-release-process.ps1" $dir
    Set-Content "$dir\terminal.ps1" @'
$ErrorActionPreference = 'Stop'
for ($i=0; $i -lt 200 -and !(Test-Path go); $i++) { Start-Sleep -Milliseconds 100 }
if (!(Test-Path go)) { exit 1 }
if (Test-Path baseline) {
    $info = [Diagnostics.ProcessStartInfo]::new("$PWD\ZTools.exe")
    $info.WorkingDirectory = $PWD.Path
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.Environment['ELECTRON_NO_ATTACH_CONSOLE'] = '1'
    $target = [Diagnostics.Process]::Start($info).Id
} else {
    $target = & ./start-release-process.ps1 -Executable "$PWD\ZTools.exe"
}
Set-Content target $target
'@
    foreach ($baseline in @($true,$false)) {
        $job = [FixtureJob]::CreateJobObject([IntPtr]::Zero,$null)
        if (!$job) { throw 'No test job' }
        try {
            if ($baseline) { Set-Content "$dir\baseline" 1 }
            $terminal = Start-Process pwsh -WorkingDirectory $dir -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile -File ./terminal.ps1'
            if (![FixtureJob]::AssignProcessToJobObject($job,$terminal.Handle)) { throw 'Cannot isolate test terminal' }
            Set-Content "$dir\go" 1
            if (!$terminal.WaitForExit(25000) -or $terminal.ExitCode) { throw 'Test terminal failure' }
            for ($i=0;$i -lt 150 -and !(Test-Path "$dir\runtime-recovery.jsonl");$i++) { Start-Sleep -Milliseconds 100 }
            if (!(Select-String -Quiet -Path "$dir\runtime-recovery.jsonl" -Pattern 'armed')) { throw 'Observer missing' }
            $pair = @(Get-Process -Id @([int](Get-Content "$dir\target"),[int](Get-Content "$dir\guard")))
            foreach ($p in $pair) {
                $inside = $false
                if (![FixtureJob]::IsProcessInJob($p.Handle,$job,[ref]$inside) -or $inside -ne $baseline) { throw "Unexpected job membership: $inside" }
            }
            if (![FixtureJob]::TerminateJobObject($job,91)) { throw 'Test job termination failed' }
            Start-Sleep -Seconds 2
            foreach ($p in $pair) {
                if ($p.HasExited -ne $baseline) { throw "Unexpected exit: $($p.Id)" }
            }
            Write-Output "baseline=$baseline terminal exited, session terminated, surviving processes=$(@($pair|Where-Object {!$_.HasExited}).Count)"
            if (!$baseline) {
                Set-Content "$dir\finish" 1
                for ($i=0;$i -lt 100 -and !(Test-Path "$dir\recovered");$i++) { Start-Sleep -Milliseconds 100 }
                if ((Get-Content "$dir\recovered") -ne 'yes') { throw 'No recovery' }
                Write-Output 'Recovery after terminal and session exit passed'
            }
            foreach ($name in 'go','baseline','guard','target','runtime-recovery.jsonl') {
                Remove-Item -LiteralPath (Join-Path $dir $name) -ErrorAction SilentlyContinue
            }
        } finally {
            [void][FixtureJob]::CloseHandle($job)
        }
    }
} finally {
    Set-Content "$dir\finish" 1
    Start-Sleep -Milliseconds 500
    if ((Resolve-Path -LiteralPath $dir).Path -eq $dir -and (Split-Path $dir -Leaf) -match '^ZTools-session-[a-f0-9-]{36}$') {
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
