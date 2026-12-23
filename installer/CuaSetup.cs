using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace Nexus.Installation;

/// <summary>Keeps the Cua service and the agents' shared_cua entry on the driver this Nexus version ships.</summary>
internal static class CuaSetup
{
    private const string TaskName = "cua-driver-serve";
    private static readonly string Schtasks = Path.Combine(Environment.SystemDirectory, "schtasks.exe");
    private const string Pipe = @"\\.\pipe\cua-driver";

    // Cua offers its fast apps, browser and computer tools only when an agent starts it directly, not through the service pipe.
    internal static readonly string[] AgentArguments = ["mcp", "--grant", "existing-profile"];

    /// <summary>True for the entry that Nexus wrote up to 1.38, whichever driver copy it names. Other entries belong to the user.</summary>
    internal static bool IsPipeRegistration(string entry) =>
        entry.Split('\n').Any(line => line.Trim().Equals($"Args: mcp --socket {Pipe}", StringComparison.OrdinalIgnoreCase));

    internal static bool TaskUses(string taskXml, string driver) =>
        taskXml.Contains(SecurityElement.Escape(driver)!, StringComparison.OrdinalIgnoreCase);

    /// <summary>The user's own task on another driver, keeping its other settings, such as access to signed-in browser profiles.
    /// Null when the task does not name a Cua Driver in a form that can be changed safely.</summary>
    internal static string? Repoint(string taskXml, string driver)
    {
        var paths = Regex.Matches(taskXml, @"[A-Za-z]:\\[^'""<>|]*?cua-driver\.exe", RegexOptions.IgnoreCase);
        return paths.Count == 1 && !driver.Contains('\'')
            ? taskXml.Replace(paths[0].Value, SecurityElement.Escape(driver)!, StringComparison.Ordinal) : null;
    }

    private static async Task RegisterServiceAsync(string driver, string? taskXml)
    {
        if (taskXml is null || Repoint(taskXml, driver) is not { } updated)
        {
            await Program.Require(driver, ["autostart", "enable"]);
            return;
        }
        var file = Path.Combine(Path.GetTempPath(), $"nexus-cua-task-{Guid.NewGuid():N}.xml");
        try
        {
            await File.WriteAllTextAsync(file, updated, Encoding.Unicode);
            await Program.Require(Schtasks, ["/Create", "/TN", TaskName, "/XML", file, "/F"]);
        }
        finally { File.Delete(file); }
    }

    internal static async Task EnsureServiceAsync(string driver)
    {
        var status = await Program.Require(driver, ["autostart", "status"]);
        var registered = status.StartsWith("registered (", StringComparison.OrdinalIgnoreCase);
        var running = status.StartsWith("registered (running)", StringComparison.OrdinalIgnoreCase);
        // The task can start a separately installed Cua Driver, which Nexus updates would never replace.
        var task = registered ? await Program.Require(Schtasks, ["/Query", "/TN", TaskName, "/XML"]) : null;
        if (task is null || !TaskUses(task, driver))
        {
            await RegisterServiceAsync(driver, task);
            if (running)
            {
                await Program.Require(driver, ["stop"]);
                for (var attempt = 0; attempt < 50 && PipeExists(); attempt++) await Task.Delay(200);
                if (PipeExists()) throw new InvalidOperationException("The previous Cua Driver service did not stop. Sign out and in to finish the update.");
                running = false;
            }
        }
        if (!running) await Program.Require(driver, ["autostart", "kick"]);
    }

    private static bool PipeExists() => Directory.EnumerateFiles(@"\\.\pipe\").Any(pipe => pipe.Equals(Pipe, StringComparison.OrdinalIgnoreCase));

    internal static void SelfTest()
    {
        const string claude = "shared_cua:\n  Scope: User config\n  Command: C:\\Cua\\cua-driver.exe\n  Args: mcp --socket \\\\.\\pipe\\cua-driver\r\n  Environment:";
        if (!IsPipeRegistration(claude) || !IsPipeRegistration("shared_cua\n  args: mcp --socket \\\\.\\pipe\\cua-driver\n")
            || IsPipeRegistration("  Args: mcp --socket \\\\.\\pipe\\my-own-driver") || IsPipeRegistration("  Args: mcp --grant existing-profile"))
            throw new Exception("Cua registration migration would miss an old Nexus entry or replace a user's own entry.");
        TestAppCodex();
        const string task = @"<Command>powershell.exe</Command><Arguments>Start-Process -FilePath 'C:\Users\a&amp;b\Nexus\runtime\cua-driver.exe'</Arguments>";
        if (!TaskUses(task, @"C:\users\a&b\Nexus\runtime\cua-driver.exe") || TaskUses(task, @"C:\Users\a&b\Programs\Cua\cua-driver.exe"))
            throw new Exception("Cua service ownership check failed.");
        const string own = @"<Arguments>-Command ""Start-Process -FilePath 'C:\Users\a\Programs\Cua\bin\cua-driver.exe' -ArgumentList 'serve --grant existing-profile'""</Arguments>";
        if (Repoint(own, @"D:\a&b\runtime\cua-driver.exe") != @"<Arguments>-Command ""Start-Process -FilePath 'D:\a&amp;b\runtime\cua-driver.exe' -ArgumentList 'serve --grant existing-profile'""</Arguments>"
            || Repoint("<Command>other.exe</Command>", @"D:\cua-driver.exe") is not null)
            throw new Exception("Cua service migration would lose the user's task settings.");
    }

    private static void TestAppCodex()
    {
        var local = Path.Combine(Path.GetTempPath(), $"nexus-codex-{Guid.NewGuid():N}");
        try
        {
            if (Program.FindAppCodex(local) is not null) throw new Exception("Codex was found where it is not installed.");
            foreach (var (version, age) in new[] { ("a", 2), ("b", 1), ("c", 3) })
            {
                var file = Path.Combine(Directory.CreateDirectory(Path.Combine(local, "OpenAI", "Codex", "bin", version)).FullName, "codex.exe");
                File.WriteAllText(file, "");
                File.SetLastWriteTimeUtc(file, DateTime.UtcNow.AddDays(-age));
            }
            Directory.CreateDirectory(Path.Combine(local, "OpenAI", "Codex", "bin", "empty"));
            if (Program.FindAppCodex(local) != Path.Combine(local, "OpenAI", "Codex", "bin", "b", "codex.exe")) throw new Exception("Setup did not choose the newest Codex in the ChatGPT app.");
        }
        finally { if (Directory.Exists(local)) Directory.Delete(local, true); }
    }
}
