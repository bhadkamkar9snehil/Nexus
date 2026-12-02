using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;

namespace Nexus.Installation;

internal sealed class MonitorInstallation(string root, string logDirectory)
{
    private const string TaskName = "SharedHarness-Monitor";
    private const int Running = 4;
    private const int InteractiveLogon = 3;
    private const int Port = 8769;
    private const string RegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{E41F1F1C-57B8-49BB-B11D-79DC2A9A0622}_is1";
    private readonly WindowsIdentity identity = WindowsIdentity.GetCurrent();
    private dynamic? folder;
    private dynamic? wmi;

    private dynamic Folder
    {
        get
        {
            if (folder is not null) return folder;
            dynamic service = Activate("Schedule.Service");
            service.Connect();
            return folder = service.GetFolder(@"\");
        }
    }

    private dynamic Wmi => wmi ??= Activate("WbemScripting.SWbemLocator").ConnectServer(".", @"root\cimv2");

    internal async Task TakeOverAsync(bool stopClients, bool preserveTask = false, bool sameRootOnly = false)
    {
        sameRootOnly |= preserveTask;
        dynamic? task = FindTask();
        var currentSid = identity.User!.Value;
        var taskSid = currentSid;
        string? taskRoot = null;
        if (task is not null)
            (taskRoot, taskSid) = ValidateTask((object)task, sameRootOnly);

        var (roots, listeners, health) = await ResolveRootsAndListenersAsync(taskRoot, sameRootOnly);
        var processes = new List<OwnedProcess>();
        try
        {
            CollectOwnedProcesses(processes, roots, listeners, health, stopClients, currentSid, taskRoot, taskSid);
            var currentListeners = Windows.PortOwners(Port);
            if (currentListeners.Count > 0 && (currentListeners.Count != 1 ||
                !processes.Any(entry => entry.Monitor && currentListeners.Contains(entry.Process.Id) && !entry.Process.HasExited)))
                throw UnverifiedListener(currentListeners);

            await TransferAsync(task, processes, preserveTask);
        }
        finally
        {
            foreach (var process in processes) process.Process.Dispose();
        }
    }

    private async Task<(HashSet<string> Roots, HashSet<int> Listeners, MonitorHealth? Health)> ResolveRootsAndListenersAsync(
        string? taskRoot, bool sameRootOnly)
    {
        var roots = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { root };
        if (taskRoot is not null) roots.Add(taskRoot);
        if (!sameRootOnly) AddRegisteredRoot(roots);

        var listeners = Windows.PortOwners(Port);
        var health = listeners.Count == 0 ? null : await MonitorHealth.ReadAsync();
        if (listeners.Count > 0)
        {
            if (listeners.Count != 1 || (health is null ? taskRoot is null : !listeners.Contains(health.Pid)))
                throw UnverifiedListener(listeners);
            if (health is not null && !roots.Contains(health.Root) && (sameRootOnly || !IsNexusRoot(health.Root)))
                throw new InvalidOperationException("The monitor's installation directory could not be verified.");
            if (health is not null) roots.Add(health.Root);
        }
        return (roots, listeners, health);
    }

    private void CollectOwnedProcesses(
        List<OwnedProcess> processes,
        HashSet<string> roots,
        HashSet<int> listeners,
        MonitorHealth? health,
        bool stopClients,
        string currentSid,
        string? taskRoot,
        string taskSid)
    {
        const string query = "SELECT ProcessId,Name,ExecutablePath,CommandLine,CreationDate FROM Win32_Process WHERE Name='node.exe' OR Name='powershell.exe' OR Name='pwsh.exe' OR Name='Nexus.Desktop.exe' OR Name='Nexus.UpdateHelper.exe' OR Name='cua-driver.exe' OR Name='cua-driver-uia.exe' OR Name='uffs.exe' OR Name='uffsd.exe' OR Name='uffs-broker.exe' OR Name='rg.exe'";
        foreach (dynamic candidate in Wmi.ExecQuery(query))
            TryAddOwnedProcess(candidate, processes, roots, listeners, health, stopClients, currentSid, taskRoot, taskSid);
    }

    private void TryAddOwnedProcess(
        dynamic candidate,
        List<OwnedProcess> processes,
        HashSet<string> roots,
        HashSet<int> listeners,
        MonitorHealth? health,
        bool stopClients,
        string currentSid,
        string? taskRoot,
        string taskSid)
    {
        var name = (string)ReadProperty(candidate, "Name");
        var arguments = Windows.Arguments(ReadProperty(candidate, "CommandLine") as string ?? "");
        var executable = ReadProperty(candidate, "ExecutablePath") as string;
        if (!roots.Any(candidateRoot => Matches(name, executable, arguments, candidateRoot, stopClients))) return;
        var pid = Convert.ToInt32(ReadProperty(candidate, "ProcessId"));
        Process process;
        try
        {
            process = Process.GetProcessById(pid);
            _ = process.Handle;
        }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException) { return; }
        processes.Add(new OwnedProcess(process, false));
        if (process.HasExited) return;

        var processPath = $"Win32_Process.Handle=\"{pid}\"";
        object? started;
        try { started = ReadProperty(Wmi.Get(processPath), "CreationDate"); }
        catch (Exception) when (process.HasExited) { return; }
        if (ReadProperty(candidate, "CreationDate") is not string originalStart || !Equals(originalStart, started))
        {
            processes.RemoveAt(processes.Count - 1);
            process.Dispose();
            return;
        }
        var ownerSid = Windows.ProcessOwner(process.SafeHandle);
        if (process.HasExited) return;
        if (ownerSid != currentSid && (taskRoot is null || ownerSid != taskSid || !Matches(name, executable, arguments, taskRoot, stopClients)))
            throw new UnauthorizedAccessException($"Nexus process PID {pid} belongs to another or unidentified user.");
        var monitor = listeners.Contains(pid) && (health is not null
            ? name.Equals("node.exe", StringComparison.OrdinalIgnoreCase) && arguments.Length > 1 && IsFile(arguments[1], health.Root, "monitor.mjs")
            : IsStalledMonitor(executable, arguments, ownerSid, taskRoot, taskSid));
        processes[^1] = new OwnedProcess(process, monitor);
    }

    private static InvalidOperationException UnverifiedListener(IEnumerable<int> listeners) =>
        new($"Port {Port} is held by an unverified process (PID {string.Join(", ", listeners)}). No process was stopped.");

    internal static bool IsStalledMonitor(string? executable, string[] arguments, string? ownerSid, string? taskRoot, string taskSid) =>
        taskRoot is not null && ownerSid == taskSid &&
        IsFile(executable, taskRoot, @"runtime\node.exe") &&
        arguments is [_, var script] && IsFile(script, taskRoot, "monitor.mjs");

    private (string Root, string Sid) ValidateTask(dynamic task, bool sameRootOnly)
    {
        string taskRoot = ResolveTaskRoot(task);
        string taskSid = ResolveSid((string)task.Definition.Principal.UserId);
        var own = taskSid == identity.User!.Value;
        if (sameRootOnly && (!own || !root.Equals(taskRoot, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("The monitor task belongs to another installation or Windows user.");
        if (!own && !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
            throw new UnauthorizedAccessException("The Nexus monitor task belongs to another Windows user. Administrator approval is required.");
        if ((!own || Directory.Exists(taskRoot)) && !IsNexusRoot(taskRoot))
            throw new InvalidOperationException("The existing task does not point to a verified Nexus installation.");
        return (taskRoot, taskSid);
    }

    private static void AddRegisteredRoot(HashSet<string> roots)
    {
        using var registry = Registry.CurrentUser.OpenSubKey(RegistryPath);
        if (registry?.GetValue("InstallLocation") is string installed && Path.IsPathFullyQualified(installed) && IsNexusRoot(installed))
            roots.Add(SetupPath.Normalize(installed));
    }

    private async Task TransferAsync(dynamic? task, List<OwnedProcess> processes, bool preserveTask)
    {
        string? backup = null;
        string? xml = null;
        string? owner = null;
        var wasRunning = task is not null && (int)task.State == Running;
        try
        {
            if (task is not null)
            {
                owner = (string)task.Definition.Principal.UserId;
                xml = (string)task.Xml;
                var directory = Path.Combine(logDirectory, "installer-migrations");
                Directory.CreateDirectory(directory);
                backup = Path.Combine(directory, $"SharedHarness-Monitor-{Guid.NewGuid():N}.xml");
                var encoding = xml.StartsWith("<?xml", StringComparison.Ordinal) &&
                    xml.Split('>', 2)[0].Contains("UTF-16", StringComparison.OrdinalIgnoreCase)
                    ? Encoding.Unicode : Encoding.UTF8;
                File.WriteAllText(backup, xml, encoding);
                if (wasRunning) task.Stop(0);
                if (!preserveTask) Folder.DeleteTask(TaskName, 0);
            }

            foreach (var entry in processes)
            {
                if (entry.Process.HasExited) continue;
                try { Windows.StopProcess(entry.Process.SafeHandle); }
                catch (Exception error) when ((error is InvalidOperationException or System.ComponentModel.Win32Exception) && entry.Process.HasExited) { }
            }
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            foreach (var entry in processes) await entry.Process.WaitForExitAsync(deadline.Token);
            while (Windows.PortOwners(Port).Count > 0) await Task.Delay(200, deadline.Token);
        }
        catch (Exception original)
        {
            if (backup is not null && xml is not null && owner is not null)
            {
                try { RestoreTask(xml, owner, wasRunning); }
                catch (Exception rollback)
                {
                    throw new InvalidOperationException($"{original.Message} The previous task could not be restored automatically. Task backup: {backup}. {rollback.Message}", original);
                }
            }
            throw;
        }
    }

    private void RestoreTask(string xml, string owner, bool wasRunning)
    {
        dynamic? restored = FindTask();
        if (restored is null)
            restored = Folder.RegisterTask(TaskName, xml, 2, owner, null, InteractiveLogon, null);
        else if (!string.Equals(xml, (string)restored.Xml, StringComparison.Ordinal))
            throw new InvalidOperationException("A different monitor task now owns the task name.");
        if (wasRunning && (int)restored.State != Running) restored.Run(null);
    }

    internal async Task ControlAsync(string action)
    {
        if (action == "stop")
        {
            await TakeOverAsync(stopClients: false, preserveTask: true);
            Console.WriteLine("Monitor stopped intentionally. Sign-in startup is preserved.");
            return;
        }
        if (action is "start" or "installstartup") await ProvisionAsync();
        else if (action != "status") throw new ArgumentException("Unknown monitor action.");
        var health = await MonitorHealth.ReadAsync();
        if (health is null)
        {
            if (Windows.PortOwners(Port).Count != 0) throw new InvalidOperationException("Port 8769 belongs to an unknown process.");
            Console.WriteLine("Monitor is stopped.");
        }
        else if (!health.Root.Equals(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Another installation owns the monitor.");
        else Console.WriteLine($"Monitor ready: http://127.0.0.1:8769 (PID {health.Pid})");
    }

    internal object RuntimeStatus()
    {
        dynamic? task = FindTask();
        string[] taskStates = ["Unknown", "Disabled", "Queued", "Ready", "Running"];
        var state = task is null ? -1 : (int)task.State;
        var broker = "Missing";
        foreach (dynamic service in Wmi.ExecQuery("SELECT State FROM Win32_Service WHERE Name='UffsAccessBroker'"))
            broker = (string)ReadProperty(service, "State");
        return new { startup = task is not null, taskState = state == -1 ? "Missing" : taskStates.ElementAtOrDefault(state) ?? "Unknown", broker };
    }

    internal async Task RestartAsync(string operation, Guid id)
    {
        var name = $"Nexus-Restart-{id:D}";
        if (operation == "schedule")
        {
            dynamic service = Activate("Schedule.Service");
            service.Connect();
            dynamic task = service.NewTask(0);
            task.Principal.UserId = identity.Name;
            task.Principal.LogonType = InteractiveLogon;
            task.Settings.DisallowStartIfOnBatteries = false;
            task.Settings.StopIfGoingOnBatteries = false;
            dynamic action = task.Actions.Create(0);
            action.Path = Environment.ProcessPath;
            action.Arguments = $"restart run \"{root}\" {id:D}";
            dynamic registered = Folder.RegisterTaskDefinition(name, task, 2, identity.Name, null, InteractiveLogon, null);
            try { registered.Run(null); }
            catch { Folder.DeleteTask(name, 0); throw; }
            return;
        }
        if (operation == "cancel")
        {
            dynamic? task;
            try { task = Folder.GetTask(name); }
            catch (COMException error) when (error.HResult == unchecked((int)0x80070002)) { return; }
            task.Stop(0);
            Folder.DeleteTask(name, 0);
            return;
        }
        if (operation != "run") throw new ArgumentException("Unknown restart operation.");
        try { await ApplicationRestart.RunAsync(root, logs: logDirectory, id, ReadCommandLine); }
        finally { try { Folder.DeleteTask(name, 0); } catch (COMException) { } }
    }

    private string ReadCommandLine(int pid)
    {
        dynamic row = Wmi.Get($"Win32_Process.Handle=\"{pid}\"");
        return ReadProperty(row, "CommandLine") as string ?? "";
    }

    internal async Task ProvisionAsync()
    {
        var existing = FindTask();
        if (existing is not null)
        {
            ValidateTask(existing, sameRootOnly: true);
            if (IsFile((string)existing.Definition.Actions.Item(1).Path, root, "Nexus.UpdateHelper.exe"))
            {
                if ((int)existing.State != Running) existing.Run(null);
            }
            else
            {
                await TakeOverAsync(stopClients: false, sameRootOnly: true);
                existing = null;
            }
        }
        if (existing is null)
        {
            if (Windows.PortOwners(Port).Count > 0) throw new InvalidOperationException($"Port {Port} is already in use.");
            dynamic service = Activate("Schedule.Service");
            service.Connect();
            dynamic definition = service.NewTask(0);
            definition.Principal.UserId = identity.Name;
            definition.Principal.LogonType = InteractiveLogon;
            definition.Settings.DisallowStartIfOnBatteries = false;
            definition.Settings.StopIfGoingOnBatteries = false;
            definition.Settings.StartWhenAvailable = true;
            definition.Settings.MultipleInstances = 2; // Ignore new starts.
            definition.Settings.ExecutionTimeLimit = "PT0S";
            definition.Settings.RestartCount = 999;
            definition.Settings.RestartInterval = "PT1M";
            dynamic trigger = definition.Triggers.Create(9);
            trigger.UserId = identity.Name;
            dynamic action = definition.Actions.Create(0);
            action.Path = Path.Combine(root, "Nexus.UpdateHelper.exe");
            if (!File.Exists((string)action.Path)) throw new FileNotFoundException("Native monitor helper is missing.");
            action.Arguments = "monitor-run";
            action.WorkingDirectory = root;
            // Keep the same user able to transfer the task from a non-elevated update.
            var taskSecurity = $"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;{identity.User!.Value})";
            existing = Folder.RegisterTaskDefinition(TaskName, definition, 2, identity.Name, null, InteractiveLogon, taskSecurity);
            existing.Run(null);
        }

        if (!await WaitHealthyAsync(TimeSpan.FromSeconds(60)))
            throw new InvalidOperationException("The Nexus monitor did not become ready. See monitor-error.log and the scheduled task history.");
    }

    internal async Task<bool> WaitHealthyAsync(TimeSpan timeout)
    {
        var deadline = Stopwatch.StartNew();
        while (deadline.Elapsed < timeout)
        {
            var health = await MonitorHealth.ReadAsync();
            if (health is not null && health.MatchesManagedRoot(root) &&
                Windows.PortOwners(Port).SetEquals([health.Pid]) && FindTask() is { } task && (int)task.State == Running &&
                ResolveTaskRoot(task).Equals(root, StringComparison.OrdinalIgnoreCase)) return true;
            await Task.Delay(500);
        }
        return false;
    }

    private dynamic? FindTask()
    {
        try { return Folder.GetTask(TaskName); }
        catch (Exception error) when (error.HResult == unchecked((int)0x80070002)) { return null; }
    }

    private static string ResolveTaskRoot(dynamic task)
    {
        dynamic actions = task.Definition.Actions;
        if ((int)actions.Count != 1 || (int)actions.Item(1).Type != 0)
            throw new InvalidOperationException("The existing scheduled task is not a recognized Nexus task.");
        dynamic action = actions.Item(1);
        var path = (string)action.Path;
        var args = Windows.Arguments("task " + (string)action.Arguments);
        return MonitorTaskRoot(path, args) ?? throw new InvalidOperationException("The existing scheduled task is not a recognized Nexus monitor.");
    }

    internal static bool Matches(string name, string? executable, string[] arguments, string directory, bool stopClients)
    {
        if (stopClients && !string.IsNullOrWhiteSpace(executable) && IsUnderDirectory(executable, Path.Combine(directory, "runtime")))
            return true;
        if (name.Equals("Nexus.UpdateHelper.exe", StringComparison.OrdinalIgnoreCase))
            return IsFile(executable, directory, "Nexus.UpdateHelper.exe") && arguments is [_, "monitor-run"];
        if (name.Equals("Nexus.Desktop.exe", StringComparison.OrdinalIgnoreCase))
            return stopClients && IsFile(executable, directory, "Nexus.Desktop.exe");
        if (name.Equals("node.exe", StringComparison.OrdinalIgnoreCase))
            return arguments.Length > 1 && (IsFile(arguments[1], directory, "monitor.mjs") ||
                (stopClients && IsFile(arguments[1], directory, @"jev-use\start.mjs")));
        return IsFile(MonitorScript(name, arguments), directory, "Monitor.ps1");
    }

    private static bool IsUnderDirectory(string path, string directory)
    {
        try
        {
            var fullPath = Path.GetFullPath(path);
            var fullDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory)) + Path.DirectorySeparatorChar;
            return fullPath.StartsWith(fullDir, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return false;
        }
    }

    internal static string? MonitorTaskRoot(string path, string[] args)
    {
        if (Path.IsPathFullyQualified(path) && Path.GetFileName(path).Equals("Nexus.UpdateHelper.exe", StringComparison.OrdinalIgnoreCase)
            && args is [_, "monitor-run"])
            return SetupPath.Normalize(Path.GetDirectoryName(path)!);
        var script = MonitorScript(path, args);
        return script is not null && Path.IsPathFullyQualified(script) && Path.GetFileName(script).Equals("Monitor.ps1", StringComparison.OrdinalIgnoreCase)
            ? SetupPath.Normalize(Path.GetDirectoryName(script)!) : null;
    }

    private static string? MonitorScript(string name, string[] args)
    {
        if (!new[] { "powershell.exe", "pwsh.exe" }.Contains(Path.GetFileName(name), StringComparer.OrdinalIgnoreCase)) return null;
        for (var index = 1; index < args.Length; index++)
        {
            switch (args[index].ToLowerInvariant())
            {
                case "-noprofile": case "-noninteractive": continue;
                case "-windowstyle" when index + 1 < args.Length && args[index + 1].Equals("Hidden", StringComparison.OrdinalIgnoreCase): index++; continue;
                case "-executionpolicy" when index + 1 < args.Length && args[index + 1].Equals("Bypass", StringComparison.OrdinalIgnoreCase): index++; continue;
                case "-file" when index + 2 < args.Length && args[index + 2].Equals("Run", StringComparison.OrdinalIgnoreCase): return args[index + 1];
                default: return null;
            }
        }
        return null;
    }

    private static bool IsNexusRoot(string directory) =>
        (File.Exists(Path.Combine(directory, "Monitor.ps1")) || File.Exists(Path.Combine(directory, "Nexus.UpdateHelper.exe"))) &&
        File.Exists(Path.Combine(directory, "monitor.mjs")) &&
        File.Exists(Path.Combine(directory, "version.mjs"));

    private static bool IsFile(string? path, string directory, string file) =>
        Path.Combine(directory, file).Equals(path, StringComparison.OrdinalIgnoreCase);

    private static string ResolveSid(string user) => user.StartsWith("S-1-", StringComparison.OrdinalIgnoreCase)
        ? new SecurityIdentifier(user).Value
        : ((SecurityIdentifier)new NTAccount(user).Translate(typeof(SecurityIdentifier))).Value;

    private static dynamic Activate(string name) => Activator.CreateInstance(Type.GetTypeFromProgID(name, throwOnError: true)!)!;

    private static object? ReadProperty(dynamic instance, string name) => instance.Properties_.Item(name, 0).Value;

    private sealed record OwnedProcess(Process Process, bool Monitor);
}
