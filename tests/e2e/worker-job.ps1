# One non-inheritable Windows job per Playwright worker. This helper starts
# OUTSIDE that job, before the worker is enrolled and before Electron launches.
param([Parameter(Mandatory)][int]$Worker,[Parameter(Mandatory)][int]$Runner,
      [Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference = 'Stop'
if ($env:TEST_WORKER_INDEX -notmatch '^\d+$') { throw 'Not a Playwright worker' }
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ComponentModel;

public static class TestJob {
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr sa,string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,IntPtr data,int size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,int size,IntPtr written);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process,int kind,[Out] IntPtr[] data,int size,out int written);

    // Resolve the actual creator while its process object is pinned, never by image name.
    static int Parent(Process child) {
        var data=new IntPtr[6];
        int size;
        if(NtQueryInformationProcess(child.Handle,0,data,IntPtr.Size*6,out size)!=0) throw new InvalidOperationException("parent");
        return data[5].ToInt32();
    }
    static int Active(IntPtr job,IntPtr buffer) {
        if(!QueryInformationJobObject(job,1,buffer,48,IntPtr.Zero)) throw new Win32Exception();
        return Marshal.ReadInt32(buffer,40);
    }
    static void Log(string path,string stage,int count) {
        File.AppendAllText(path, DateTime.UtcNow.ToString("o")+" "+stage+" active="+count+Environment.NewLine);
    }
    public static void Watch(int workerId,int runnerId,string path) {
        using(var self=Process.GetCurrentProcess())
        using(var worker=Process.GetProcessById(workerId))
        using(var runner=Process.GetProcessById(runnerId)) {
            if(Parent(self)!=workerId || Parent(worker)!=runnerId ||
               worker.StartTime>self.StartTime || runner.StartTime>worker.StartTime ||
               worker.HasExited || runner.HasExited) throw new InvalidOperationException("lineage");
            var job=CreateJobObject(IntPtr.Zero,null);
            if(job==IntPtr.Zero) throw new Win32Exception();
            int bytes=IntPtr.Size==8?144:112;
            var data=Marshal.AllocHGlobal(bytes);
            try {
                // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE also covers abrupt helper exit.
                Marshal.Copy(new byte[bytes],0,data,bytes);
                Marshal.WriteInt32(data,16,0x2000);
                if(!SetInformationJobObject(job,9,data,bytes) ||
                   !AssignProcessToJobObject(job,worker.Handle)) throw new Win32Exception();
                Log(path,"ready worker="+workerId+" runner="+runnerId,Active(job,data));

                bool overdue=false;
                while(!worker.WaitForExit(100) && !runner.HasExited) {
                    if(!File.Exists(path+".check")) continue;
                    // Allow Chromium utilities a short interval to finish normally.
                    int count=Active(job,data);
                    for(int i=0;i<40 && count>1 && !worker.HasExited && !runner.HasExited;i++){
                        System.Threading.Thread.Sleep(50);
                        count=Active(job,data);
                    }
                    File.Delete(path+".check");
                    Log(path,"check",count);
                    // Teardown has already exhausted both grace intervals. Give Playwright
                    // time to report the error, but do not depend on a hung app.close().
                    if(count>1) {
                        for(int n=0;n<30 && !runner.HasExited && !worker.WaitForExit(100);n++){
                            if(Active(job,data)<=1) break;
                        }
                        if(Active(job,data)>1) { overdue=true; break; }
                    }

                }
                int remaining=Active(job,data);
                Log(path,worker.HasExited?"worker-exit":runner.HasExited?"runner-exit":overdue?"teardown-timeout":"stop",remaining);
                if(remaining>0) {
                    if(!TerminateJobObject(job,72)) throw new Win32Exception();
                    for(int i=0;i<100 && Active(job,data)>0;i++) System.Threading.Thread.Sleep(50);
                }
                Log(path,"closed",Active(job,data));
            } finally {
                CloseHandle(job);
                Marshal.FreeHGlobal(data);
            }
        }
    }
}
'@
[TestJob]::Watch($Worker,$Runner,$Evidence)
