using System.Diagnostics;
using System.IO;
using Nexus.Installation;

namespace Nexus.Desktop;

internal sealed class MonitorHost(string root)
{
    private readonly string _root = Path.GetFullPath(root);
    private readonly SemaphoreSlim _gate = new(1, 1);

    internal async Task<bool> IsHealthyAsync() => (await MonitorHealth.ReadAsync())?.Root.Equals(_root, StringComparison.OrdinalIgnoreCase) == true;

    internal async Task<bool> EnsureRunningAsync()
    {
        await _gate.WaitAsync();
        try
        {
            if (await IsHealthyAsync()) return true;
            var setup = Path.Combine(_root, "Nexus.Setup.exe");
            var installed = File.Exists(setup);
            var info = new ProcessStartInfo(installed ? setup : Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"))
            { WorkingDirectory = _root, UseShellExecute = false, CreateNoWindow = true };
            string[] args = installed ? ["monitor", "start", _root] :
                ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", Path.Combine(_root, "Monitor.ps1"), "Start"];
            foreach (var arg in args) info.ArgumentList.Add(arg);
            using var child = Process.Start(info);
            if (child is null) return false;
            await child.WaitForExitAsync();
            return child.ExitCode == 0 && await IsHealthyAsync();
        }
        catch { return false; }
        finally { _gate.Release(); }
    }
}
