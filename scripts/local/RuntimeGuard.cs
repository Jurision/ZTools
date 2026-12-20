using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// One observer per ready Windows host. It never installs a service, hook, or startup entry.
internal static class RuntimeGuard
{
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static string journal;
    private static int pid;

    // Only numeric diagnostics and fixed phase names are allowed in this bounded journal.
    private static void Record(string phase, int code, long seconds)
    {
        try {
            if (File.Exists(journal) && new FileInfo(journal).Length > 131072) {
                File.Delete(journal + ".1");
                File.Move(journal, journal + ".1");
            }
            File.AppendAllText(journal, String.Format(Invariant,
                "{{\"at\":\"{0:o}\",\"pid\":{1},\"phase\":\"{2}\",\"exitCode\":{3},\"uptimeSeconds\":{4}}}\n",
                DateTime.UtcNow, pid, phase, code, seconds), new UTF8Encoding(false));
        } catch { /* Diagnostics failure must not crash the host. */ }
    }

    // A user opening the launcher during the grace period takes precedence over recovery.
    private static bool AlreadyRunning(string exe, int session)
    {
        foreach (Process candidate in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe))) {
            using (candidate) {
                try {
                    if (candidate.SessionId == session && String.Equals(
                        candidate.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return true;
                } catch (InvalidOperationException) { /* process ended */ }
                catch (System.ComponentModel.Win32Exception) { /* unrelated protected process */ }
            }
        }
        return false;
    }

    private static int Main(string[] args)
    {
        if (args.Length != 2 || !Int32.TryParse(args[0], out pid)) return 2;
        try {
            // Resolve only the host packaged with this observer. Never execute an argument path.
            string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\..\..\..\"));
            string exe = Path.Combine(root, "ZTools.exe");
            journal = Path.Combine(args[1], "runtime-recovery.jsonl");
            using (Process host = Process.GetProcessById(pid)) {
                // Pin the process handle before waiting so PID recycling cannot redirect recovery.
                IntPtr handle = host.Handle;
                if (host.SessionId != Process.GetCurrentProcess().SessionId ||
                    !String.Equals(host.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return 3;
                int session = host.SessionId;
                var age = Stopwatch.StartNew();
                bool recovered = Environment.GetEnvironmentVariable("ZTOOLS_RECOVERED") == "1";
                Record("armed", 0, 0);
                // Electron sends a single stop byte before accepted shutdown. EOF alone may mean a crash.
                var disarmed = new ManualResetEvent(false);
                var reader = new Thread(delegate() {
                    try { if (Console.OpenStandardInput().ReadByte() == 1) disarmed.Set(); }
                    catch (IOException) { /* a broken pipe alone is not a shutdown signal */ }
                });
                reader.IsBackground = true;
                reader.Start();
                host.WaitForExit();
                int code = host.ExitCode;
                long seconds = (long)age.Elapsed.TotalSeconds;
                if (disarmed.WaitOne(250)) return 0;
                // Exit code zero alone is ambiguous. Keep evidence but respect a clean exit.
                if (code == 0) {
                    Record("unannounced-clean-exit", code, seconds);
                    return 0;
                }
                Record("unexpected-exit", code, seconds);
                // One recovery per ten minutes. Do not recreate a failing session indefinitely.
                if (recovered && seconds < 600) {
                    Record("restart-limited", code, seconds);
                    return 0;
                }
                Thread.Sleep(2200);
                if (GetSystemMetrics(0x2000) != 0 || code == unchecked((int)0xC00002FE) ||
                    !File.Exists(exe) || AlreadyRunning(exe, session)) {
                    Record("restart-suppressed", code, seconds);
                    return 0;
                }
                // Start from the verified directory with no previous query, file or command arguments.
                var start = new ProcessStartInfo(exe) {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                start.EnvironmentVariables["ELECTRON_NO_ATTACH_CONSOLE"] = "1";
                start.EnvironmentVariables["ZTOOLS_RECOVERED"] = "1";
                using (Process next = Process.Start(start)) {
                    Record("restart-requested", code, seconds);
                }
            }
            return 0;
        } catch {
            Record("guard-error", -1, 0);
            return 1;
        }
    }
}
