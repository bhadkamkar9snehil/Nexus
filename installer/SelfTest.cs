using System.Net;
using System.Net.Sockets;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.Json;

namespace Nexus.Installation;

internal static class SelfTest
{
    internal static void Run()
    {
        if (AutoUpdater.RequiresInteractiveElevation(1, false, 0) != true ||
            AutoUpdater.RequiresInteractiveElevation(1, true, null) != false ||
            AutoUpdater.RequiresInteractiveElevation(2, true, 5) != true ||
            AutoUpdater.RequiresInteractiveElevation(3, false, 0) != false ||
            AutoUpdater.RequiresInteractiveElevation(3, false, null) != true)
            throw new Exception("Updater elevation policy regression.");
        var args = Windows.Arguments("node.exe \"C:\\Program Files\\Nexus\\monitor.mjs\" extra");
        if (args is not ["node.exe", @"C:\Program Files\Nexus\monitor.mjs", "extra"]) throw new Exception("Windows argument parsing failed.");
        TestMonitorLifecycle();
        TestSkillInstall();
        TestRestartIdentity();
        CuaSetup.SelfTest();
        PayloadManifest.SelfTest();
        RecoverySelfTest.Run();
        AutoUpdaterSelfTest.Run();
        using var process = Process.GetCurrentProcess();
        using var identity = WindowsIdentity.GetCurrent();
        if (Windows.ProcessOwner(process.SafeHandle) != identity.User?.Value) throw new Exception("Windows process owner lookup failed.");
        if (!Windows.IsAccessDenied(new COMException("Fixture scheduler access denied", unchecked((int)0x80070005))))
            throw new Exception("Scheduler access-denied detection failed.");
        IPAddress[] addresses = Socket.OSSupportsIPv6 ? [IPAddress.Loopback, IPAddress.IPv6Loopback] : [IPAddress.Loopback];
        foreach (var address in addresses)
        {
            using var listener = new TcpListener(address, 0);
            listener.Start();
            if (!Windows.PortOwners(((IPEndPoint)listener.LocalEndpoint).Port).SetEquals([Environment.ProcessId]))
                throw new Exception($"TCP PID ownership check failed for {address}.");
        }
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile, Environment.SpecialFolderOption.DoNotVerify);
        if (!Path.IsPathFullyQualified(profile)) profile = AppContext.BaseDirectory;
        var working = Path.Combine(profile, "nexus-setup-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (!SetupPath.CanUpgradeUnderDriveRoot(working, Path.GetPathRoot(working)!, working)
                || SetupPath.CanUpgradeUnderDriveRoot(working, profile, working)
                || SetupPath.CanUpgradeUnderDriveRoot(working, Path.GetPathRoot(working)!, Path.Combine(profile, "other")))
                throw new Exception("Existing installation exception is too broad.");
            if (SetupPath.ValidateDestination(working, working) != working || Directory.EnumerateFileSystemEntries(working).Any())
                throw new Exception("Destination probe failed.");
            File.WriteAllText(Path.Combine(working, ".git"), "fixture");
            try { SetupPath.ValidateDestination(Path.Combine(working, "nested"), Path.Combine(working, "nested")); }
            catch (ArgumentException) { Console.WriteLine("Installer self-test passed."); return; }
            throw new Exception("Git working directory was accepted.");
        }
        finally
        {
            File.Delete(Path.Combine(working, ".git"));
            Directory.Delete(working);
        }
    }

    private static void TestRestartIdentity()
    {
        var root = Directory.CreateTempSubdirectory("nexus-restart-test-").FullName;
        try
        {
            var folder = Directory.CreateDirectory(Path.Combine(root, "restarts"));
            var id = Guid.NewGuid();
            var file = Path.Combine(folder.FullName, $"{id:D}.json");
            File.WriteAllText(file, JsonSerializer.Serialize(new
                { pid = Environment.ProcessId, expected_name = "fixture", expected_start_time = "1", confirm = true, state = "preparing" }));
            ApplicationRestart.RunAsync(root, root, id, _ => throw new Exception("Identity check must precede command-line access.")).GetAwaiter().GetResult();
            using var state = JsonDocument.Parse(File.ReadAllText(file));
            if (state.RootElement.GetProperty("state").GetString() != "failed" ||
                state.RootElement.GetProperty("error").GetString() != "Process identity changed.")
                throw new Exception("Restart did not refuse a stale process identity.");
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    private static void TestSkillInstall()
    {
        var root = Directory.CreateTempSubdirectory("nexus-skill-test-").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(root, ".codex"));
            var source = Path.Combine(root, "skills", "shared-harness");
            Directory.CreateDirectory(Path.Combine(source, "references"));
            File.WriteAllText(Path.Combine(source, "SKILL.md"), "initial");
            File.WriteAllText(Path.Combine(source, "references", "tools.md"), "reference");
            var destination = Path.Combine(root, ".codex", "skills", "shared-harness");
            var installed = Path.Combine(destination, "SKILL.md");
            Program.InstallSkill(root, "codex", update: false, profile: root);
            File.WriteAllText(Path.Combine(source, "SKILL.md"), "updated");
            Program.InstallSkill(root, "codex", update: false, profile: root);
            if (File.ReadAllText(installed) != "initial") throw new Exception("Skill replaced without update.");
            Program.InstallSkill(root, "codex", update: true, profile: root);
            if (File.ReadAllText(installed) != "updated") throw new Exception("Managed skill did not refresh.");
            File.Delete(Path.Combine(destination, ".harness-managed"));
            File.WriteAllText(installed, "user-owned");
            Program.InstallSkill(root, "codex", update: true, profile: root);
            if (File.ReadAllText(installed) != "user-owned") throw new Exception("User-owned skill was replaced.");
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    private static void TestMonitorLifecycle()
    {
        var testRoot = @"C:\Fixture\Nexus";
        var native = Path.Combine(testRoot, "Nexus.UpdateHelper.exe");
        var daemon = Path.Combine(testRoot, @"runtime\uffsd.exe");
        if (!MonitorInstallation.Matches("uffsd.exe", daemon, [], testRoot, true) ||
            MonitorInstallation.Matches("uffsd.exe", daemon, [], testRoot, false) ||
            MonitorInstallation.Matches("uffsd.exe", @"C:\Tools\uffs\uffsd.exe", [], testRoot, true) ||
            MonitorInstallation.Matches("uffsd.exe", Path.Combine(testRoot, @"runtime-other\uffsd.exe"), [], testRoot, true) ||
            MonitorInstallation.Matches("node.exe", @"C:\Tools\node.exe", ["node.exe", "server.js", Path.Combine(testRoot, "monitor.mjs")], testRoot, true))
            throw new Exception("Takeover process scope regression.");
        if (MonitorInstallation.MonitorTaskRoot(native, ["task", "monitor-run"]) != testRoot ||
            MonitorInstallation.MonitorTaskRoot(native, ["task", "auto-update"]) is not null ||
            MonitorInstallation.MonitorTaskRoot("Nexus.UpdateHelper.exe", ["task", "monitor-run"]) is not null ||
            MonitorInstallation.MonitorTaskRoot("powershell.exe", ["task", "-NoProfile", "-File", Path.Combine(testRoot, "Monitor.ps1"), "Run"]) != testRoot)
            throw new Exception("Native and legacy monitor task identity regression.");
        var bundledNode = Path.Combine(testRoot, @"runtime\node.exe");
        var monitor = Path.Combine(testRoot, "monitor.mjs");
        const string taskSid = "S-1-5-21-1";
        if (!MonitorInstallation.IsStalledMonitor(bundledNode, ["node.exe", monitor], taskSid, testRoot, taskSid) ||
            MonitorInstallation.IsStalledMonitor(@"C:\Tools\node.exe", ["node.exe", monitor], taskSid, testRoot, taskSid) ||
            MonitorInstallation.IsStalledMonitor(bundledNode, ["node.exe", "other.mjs"], taskSid, testRoot, taskSid) ||
            MonitorInstallation.IsStalledMonitor(bundledNode, ["node.exe", monitor], "S-1-5-21-2", testRoot, taskSid) ||
            MonitorInstallation.IsStalledMonitor(bundledNode, ["node.exe", monitor], taskSid, null, taskSid))
            throw new Exception("Stalled monitor ownership regression.");
        using (var child = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "ping.exe"), "-t 127.0.0.1")
            { UseShellExecute = false, CreateNoWindow = true })!)
        {
            try
            {
                using (var job = MonitorSupervisor.CreateKillJob())
                    if (!MonitorSupervisor.AssignProcessToJobObject(job, child.SafeHandle))
                        throw new Exception("Monitor job assignment failed.");
                if (!child.WaitForExit(5000)) throw new Exception("The monitor job did not stop its child.");
            }
            finally { if (!child.HasExited) child.Kill(); }
        }
    }

}
