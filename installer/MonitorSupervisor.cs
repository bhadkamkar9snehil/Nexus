using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Nexus.Installation;

// The windowless helper owns the monitor process. Detached agent work can outlive it.
internal static class MonitorSupervisor
{
    internal static async Task<int> RunAsync(string root)
    {
        if (Windows.PortOwners(8769).Count != 0) return 1;
        var bundled = Path.Combine(root, "runtime", "node.exe");
        var start = new ProcessStartInfo(File.Exists(bundled) ? bundled : "node.exe")
        {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        start.ArgumentList.Add(Path.Combine(root, "monitor.mjs"));
        start.Environment["HARNESS_MONITOR_MANAGED"] = "1";
        _ = KeepCuaDaemonAsync(root);
        var fast = 0;
        for (var attempt = 1; attempt <= 999; attempt++)
        {
            var clock = Stopwatch.StartNew();
            foreach (var name in new[] { "monitor.log", "monitor-error.log" })
            {
                Trim(root, name);
                File.AppendAllText(Path.Combine(root, name), $"{DateTimeOffset.Now:O} monitor start, attempt {attempt}{Environment.NewLine}");
            }
            using var job = CreateKillJob();
            using var child = Process.Start(start) ?? throw new InvalidOperationException("Monitor could not start.");
            if (!AssignProcessToJobObject(job, child.SafeHandle))
            {
                var error = Marshal.GetLastWin32Error();
                if (!child.HasExited) child.Kill(entireProcessTree: true);
                throw new System.ComponentModel.Win32Exception(error);
            }
            using var output = OpenLog(root, "monitor.log");
            using var errors = OpenLog(root, "monitor-error.log");
            await Task.WhenAll(child.WaitForExitAsync(), child.StandardOutput.BaseStream.CopyToAsync(output),
                child.StandardError.BaseStream.CopyToAsync(errors));
            // Back off while the monitor dies at startup, so a persistent fault neither floods the logs nor burns the 999 attempts.
            fast = clock.Elapsed.TotalSeconds < 30 ? Math.Min(fast + 1, 5) : 0;
            var delay = fast == 0 ? 3000 : Math.Min(3000 * (1 + fast * fast), 60000);
            Trim(root, "monitor-host.log");
            File.AppendAllText(Path.Combine(root, "monitor-host.log"), $"{DateTimeOffset.Now:O} monitor exited {child.ExitCode} after {clock.Elapsed.TotalSeconds:F1}s; restarting in {delay / 1000}s, attempt {attempt}{Environment.NewLine}");
            await Task.Delay(delay);
        }
        return 1;
    }

    // shared_cua connects to the Cua daemon's named pipe, and the sign-in task starts that daemon only once. Restart it if it exits (#167).
    private static async Task KeepCuaDaemonAsync(string root)
    {
        var driver = Path.Combine(root, "runtime", "cua-driver.exe");
        if (!File.Exists(driver)) return;
        while (true)
        {
            await Task.Delay(60000);
            try
            {
                if (Directory.EnumerateFiles(@"\\.\pipe\").Any(pipe => pipe.EndsWith("cua-driver", StringComparison.OrdinalIgnoreCase))) continue;
                // Same arguments as the cua-driver-serve task, but windowless: a console daemon must not appear on the user's desktop.
                using var daemon = Process.Start(new ProcessStartInfo(driver, "serve --grant existing-profile")
                    { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root });
                Trim(root, "monitor-host.log");
                File.AppendAllText(Path.Combine(root, "monitor-host.log"), $"{DateTimeOffset.Now:O} cua-driver pipe missing; started daemon pid {daemon?.Id}{Environment.NewLine}");
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or OperationCanceledException or System.ComponentModel.Win32Exception) { }
        }
    }

    // Append, never truncate: the stderr of an earlier crash must survive the restart. Keep one 1 MiB generation.
    private static FileStream OpenLog(string root, string name) => new(Path.Combine(root, name), FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete, 1);

    private static void Trim(string root, string name)
    {
        var path = Path.Combine(root, name);
        if (File.Exists(path) && new FileInfo(path).Length > 1048576) File.Move(path, path + ".1", true);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits limits, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);

    internal static SafeFileHandle CreateKillJob()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits { Basic = new BasicLimits { LimitFlags = 0x2000 | 0x1000 } };
        if (!job.IsInvalid && SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf<ExtendedLimits>())) return job;
        var error = Marshal.GetLastWin32Error();
        job.Dispose();
        throw new System.ComponentModel.Win32Exception(error);
    }
}
