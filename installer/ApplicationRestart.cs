using System.Diagnostics;
using System.Globalization;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Nexus.Installation;

internal static class ApplicationRestart
{
    internal static async Task RunAsync(string root, string logs, Guid id, Func<int, string> readCommandLine)
    {
        var path = Path.Combine(logs, "restarts", $"{id:D}.json");
        var state = JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        void Save(string phase)
        {
            state["state"] = phase;
            state["updated_at"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            File.WriteAllText(path + ".tmp", state.ToJsonString());
            File.Move(path + ".tmp", path, overwrite: true);
        }

        try
        {
            if (state["confirm"]?.GetValue<bool>() != true || state["state"]?.GetValue<string>() != "preparing")
                throw new InvalidOperationException("Restart request is not confirmed or has already been handled.");
            using var target = Process.GetProcessById(state["pid"]!.GetValue<int>());
            using var caller = WindowsIdentity.GetCurrent();
            if (Windows.ProcessOwner(target.SafeHandle) != caller.User?.Value)
                throw new UnauthorizedAccessException("Target belongs to another or unidentified Windows user.");
            var identity = state["expected_start_time"]?.GetValue<string>();
            bool Matches() => !target.HasExited &&
                target.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(CultureInfo.InvariantCulture) == identity;
            if (!Matches() || !target.ProcessName.Equals(state["expected_name"]?.GetValue<string>(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Process identity changed.");
            var executable = target.MainModule?.FileName;
            if (string.IsNullOrEmpty(executable) || target.MainWindowHandle == IntPtr.Zero)
                throw new InvalidOperationException("Target must have an accessible executable and a main window.");
            var arguments = Windows.Arguments(readCommandLine(target.Id)).Skip(1).ToArray();
            Save("ready");
            var commit = Path.ChangeExtension(path, ".commit");
            var deadline = Stopwatch.StartNew();
            while (!File.Exists(commit) && deadline.Elapsed < TimeSpan.FromSeconds(30)) await Task.Delay(200);
            if (!File.Exists(commit)) throw new TimeoutException("The restart handoff was not confirmed.");
            File.Delete(commit);
            await Task.Delay(10000);
            if (!Matches()) throw new InvalidOperationException("Process identity changed before closing.");
            target.Refresh();
            if (state["quit_via_ctrl_q"]?.GetValue<bool>() == true) await QuitAsync(root, target, id);
            else if (!target.CloseMainWindow()) throw new InvalidOperationException("The application refused the graceful close request.");
            Save("close_requested");
            if (!target.WaitForExit(30000)) throw new TimeoutException("The application did not exit after the graceful close request.");
            Save("exited");
            var launch = new ProcessStartInfo(executable) { UseShellExecute = true };
            foreach (var arg in arguments) launch.ArgumentList.Add(arg);
            using var relaunched = Process.Start(launch) ?? throw new InvalidOperationException("Relaunch did not start a process.");
            state["arguments_restored"] = arguments.Length != 0;
            state["new_pid"] = relaunched.Id;
            await Task.Delay(3000);
            if (relaunched.HasExited) throw new InvalidOperationException("The relaunched process exited before it could be verified.");
            Save("restarted");
        }
        catch (Exception error)
        {
            state["error"] = error.Message;
            Save("failed");
        }
    }

    private static async Task QuitAsync(string root, Process target, Guid id)
    {
        var driver = Path.Combine(root, "runtime", "cua-driver.exe");
        if (!File.Exists(driver))
            driver = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Cua\cua-driver\bin\cua-driver.exe");
        if (!File.Exists(driver)) throw new FileNotFoundException("Cua Driver is unavailable for the requested quit shortcut.");
        var problem = "";
        var (exit, response) = await InvokeAsync(foreground: false);
        var unverifiable = (string?)response?["effect"] == "unverifiable";
        if (unverifiable) target.WaitForExit(3000);
        if (!target.HasExited && (unverifiable || (string?)response?["code"] == "background_unavailable"))
            (exit, _) = await InvokeAsync(foreground: true);
        if (exit != 0 && !target.HasExited) throw new InvalidOperationException($"Quit shortcut failed. {problem}".Trim());

        async Task<(int Exit, JsonNode? Response)> InvokeAsync(bool foreground)
        {
            var info = new ProcessStartInfo(driver, "call press_key")
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            using var child = Process.Start(info)!;
            var output = child.StandardOutput.ReadToEndAsync();
            var problems = child.StandardError.ReadToEndAsync();
            var request = new Dictionary<string, object> { ["pid"] = target.Id, ["window_id"] = target.MainWindowHandle.ToInt64(),
                ["key"] = "q", ["modifiers"] = new[] { "ctrl" }, ["session"] = $"nexus-restart-{id:D}" };
            if (foreground) request["delivery_mode"] = "foreground";
            await child.StandardInput.WriteLineAsync(JsonSerializer.Serialize(request));
            child.StandardInput.Close();
            try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15)); }
            catch (TimeoutException) { if (!child.HasExited) child.Kill(); throw; }
            var text = (await output).Trim();
            // Some refusals are plain text, and a driver that cannot reach its service writes only to stderr.
            if (text.StartsWith('{')) return (child.ExitCode, JsonNode.Parse(text));
            problem = text.Length > 0 ? text : (await problems).Trim();
            return (child.ExitCode, null);
        }
    }
}
