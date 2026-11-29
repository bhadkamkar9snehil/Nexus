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
        for (var attempt = 1; attempt <= 999; attempt++)
        {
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
            File.AppendAllText(Path.Combine(root, "monitor-host.log"), $"{DateTimeOffset.Now:O} monitor exited {child.ExitCode}; restarting in 3s, attempt {attempt}{Environment.NewLine}");
            await Task.Delay(3000);
        }
        return 1;
    }

    private static FileStream OpenLog(string root, string name) => new(Path.Combine(root, name), FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete, 1);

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
