using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace Nexus.Installation;

internal static partial class Program
{
    private static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    private static readonly string Logs = Path.Combine(Local, "Nexus");
    private static readonly string Profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    private static async Task<int> Main(string[] args)
    {
        string? result = null;
        var canElevate = false;
        try
        {
            if (await RunStandaloneAsync(args) is int exitCode) return exitCode;
            if (args.Length < 2) throw new ArgumentException("Usage: Nexus.Setup preflight|provision|repair|auto-update <installation directory> [result file] [--browser] [--search]");
            var operation = args[0];
            if (operation == "preflight")
            {
                if (args.Length != 3) throw new ArgumentException("Preflight requires a result file.");
                if (args[2] != "--elevated") result = args[2];
            }
            else if (operation is not ("provision" or "repair") || args.Skip(2).Any(option => option is not ("--browser" or "--search")))
                throw new ArgumentException("Unknown installer operation or option.");

            var installedLocation = GetInstalledLocation(args[1]);
            var root = SetupPath.ValidateDestination(args[1], installedLocation);
            canElevate = operation == "preflight";
            Directory.CreateDirectory(Logs);
            using var setupLock = new FileStream(Path.Combine(Logs, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            var monitor = new MonitorInstallation(root, Logs);
            if (operation == "preflight") await TimedAsync("Preflight takeover", () => monitor.TakeOverAsync(stopClients: true));
            else
            {
                await TimedAsync("Package verification", () => { ValidatePackage(root); return Task.CompletedTask; });
                if (operation == "repair") await monitor.TakeOverAsync(stopClients: false);
                // Optional configuration does not use the monitor. A failed monitor still fails setup.
                var optional = TimedAsync("Optional configuration", () => ConfigureOptionalAsync(root, args));
                try { await TimedAsync("Monitor provisioning", monitor.ProvisionAsync); }
                finally { await optional; }
                await TimedAsync("Artifact cleanup", () => { CleanupUpdateArtifacts(root); return Task.CompletedTask; });
                Log("Nexus setup completed. Managed monitor verified.");
            }
            return 0;
        }
        catch (Exception error)
        {
            var permissionDenied = Windows.IsAccessDenied(error);
            var message = permissionDenied && canElevate
                ? $"Windows denied Nexus monitor takeover. Retry with administrator approval. {error.Message}"
                : error.Message;
            Log(error.ToString());
            if (result is not null)
            {
                try { File.WriteAllText(result, message); }
                catch (Exception writeError) when (writeError is IOException or UnauthorizedAccessException)
                { Log($"Could not write the preflight result: {writeError.Message}"); }
            }
            Console.Error.WriteLine(message);
            return permissionDenied && canElevate ? 5 : 1;
        }
    }

    private static async Task<int?> RunStandaloneAsync(string[] args)
    {
        switch (args)
        {
            case ["self-test"]: SelfTest.Run(); return 0;
            case ["source-install", var sourceRoot, .. var sourceOptions]:
                await InstallSourceAsync(SetupPath.Normalize(sourceRoot), sourceOptions);
                return 0;
            case ["auto-update", .. var options]: return await AutoUpdater.RunAsync(options, Logs);
            case ["windowless", var program]: MarkWindowless(program); return 0;
            case ["compare", var installedRoot, var manifest, var output]:
                PayloadManifest.Compare(SetupPath.Normalize(installedRoot), manifest, output);
                return 0;
            case ["monitor-run"]: return await MonitorSupervisor.RunAsync(AppContext.BaseDirectory);
            case ["source-helper", var helperRoot]:
                await EnsureSourceHelperAsync(SetupPath.Normalize(helperRoot));
                return 0;
            case ["local-text", var textRoot]:
                await ConfigureLocalTextAsync(SetupPath.Normalize(textRoot));
                return 0;
            case ["key-read", var keyRoot, var alias]:
                Console.WriteLine(JsonSerializer.Serialize(UpdateState.ReadTypeSafeKey(SetupPath.Normalize(keyRoot), alias)));
                return 0;
            case ["key-save", var keyRoot, var alias]:
                UpdateState.TypeSafeKeyPath(keyRoot, alias);
                UpdateState.SaveTypeSafeKey(SetupPath.Normalize(keyRoot), alias, ReadKey());
                Console.WriteLine($"Saved {alias} for this Windows account.");
                return 0;
            case ["restart", var operation, var restartRoot, var id] when Guid.TryParseExact(id, "D", out var request):
                await new MonitorInstallation(SetupPath.Normalize(restartRoot), Logs).RestartAsync(operation, request);
                return 0;
            case ["runtime-status", var statusRoot]:
                Console.WriteLine(JsonSerializer.Serialize(new MonitorInstallation(SetupPath.Normalize(statusRoot), Logs).RuntimeStatus()));
                return 0;
            case ["skills", var skillRoot, var policy] when policy is "install" or "update":
                foreach (var agent in new[] { "agents", "codex", "claude" })
                    InstallSkill(SetupPath.Normalize(skillRoot), agent, update: policy == "update", explicitRequest: true);
                return 0;
            case ["monitor", var action, var directory]:
                var root = SetupPath.Normalize(directory);
                if (action is "start" or "installstartup") await EnsureSourceHelperAsync(root);
                await new MonitorInstallation(root, Logs).ControlAsync(action);
                return 0;
            default: return null;
        }
    }

    /// <summary>Changes the program header from console to windowless. The scheduled helper is Setup with this one change.</summary>
    internal static void MarkWindowless(string program)
    {
        using var file = new FileStream(program, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        using var reader = new BinaryReader(file);
        file.Position = 0x3c;
        var header = reader.ReadInt32();
        file.Position = header;
        if (reader.ReadUInt32() != 0x4550) throw new InvalidDataException("Not a Windows program.");
        file.Position = header + 24 + 68;
        if (reader.ReadUInt16() is not (2 or 3)) throw new InvalidDataException("Unexpected program type.");
        file.Position = header + 24 + 68;
        file.Write([2, 0]);
    }

    private static string ReadKey()
    {
        if (Console.IsInputRedirected) return Console.ReadLine() ?? "";
        Console.Error.Write("Paste the TypeSafe key: ");
        var key = new System.Text.StringBuilder();
        while (true)
        {
            var input = Console.ReadKey(intercept: true);
            if (input.Key == ConsoleKey.Enter) break;
            if (input.Key == ConsoleKey.Backspace) { if (key.Length > 0) key.Length--; }
            else if (!char.IsControl(input.KeyChar)) key.Append(input.KeyChar);
        }
        Console.Error.WriteLine();
        return key.ToString();
    }

    internal static void ValidatePackage(string root)
    {
        if (!File.Exists(Path.Combine(root, "Nexus.UpdateHelper.exe")))
            throw new InvalidDataException("The windowless update helper is missing. Download a fresh installer.");
        var runtime = Path.Combine(root, "runtime");
        // An older layout without the list is still valid for repair.
        var payload = Path.Combine(root, PayloadManifest.FileName);
        if (File.Exists(payload) && PayloadManifest.Read(payload).Keys.FirstOrDefault(name => !File.Exists(Path.Combine(root, name))) is { } missing)
            throw new InvalidDataException($"Installed file is missing: {missing}. Download a fresh installer.");
        var hashes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var checks = new List<(string File, string? Hash)>();
        using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(runtime, "SHA256.json")));
        foreach (var entry in manifest.RootElement.EnumerateArray())
        {
            var name = entry.GetProperty("name").GetString();
            if (string.IsNullOrWhiteSpace(name) || name != Path.GetFileName(name) || name is "." or ".." || !hashes.Add(name))
                throw new InvalidDataException("Invalid or duplicate runtime manifest entry.");
            checks.Add((Path.Combine(runtime, name), entry.GetProperty("sha256").GetString()));
        }
        Task.WhenAll(checks.Select(check => Task.Run(() => VerifyHash(check.File, check.Hash)))).GetAwaiter().GetResult();
        foreach (var name in new[] { "node.exe", "cua-driver.exe", "uffs.exe", "uffsd.exe", "uffs-broker.exe", "rg.exe" })
            if (!hashes.Contains(name)) throw new InvalidDataException($"Missing checksum for bundled component {name}.");
        var package = Path.Combine(root, "jev-use");
        VerifyHash(Path.Combine(package, "package-lock.json"), File.ReadAllText(Path.Combine(root, ".bundled-lock.sha256")).Trim());
        if (!File.Exists(Path.Combine(package, "node_modules", "tsx", "dist", "loader.mjs")))
            throw new InvalidDataException("Bundled Node dependencies are missing. Download a fresh installer.");
    }

    private static string InstalledVersion(string root)
    {
        try { return File.ReadAllText(Path.Combine(root, "VERSION")).Trim().TrimStart('v'); }
        catch { return "none"; }
    }

    private static void CleanupUpdateArtifacts(string root)
    {
        try
        {
            foreach (var stale in Directory.GetFiles(root, "*.nexus-old.*", SearchOption.AllDirectories))
            {
                try { File.Delete(stale); } catch { }
            }
        }
        catch { }
        var keep = $"-{InstalledVersion(root)}-";
        foreach (var dir in new[] { Path.Combine(Path.GetTempPath(), "Nexus-update"), Path.Combine(Logs, "staged") })
        {
            if (!Directory.Exists(dir)) continue;
            foreach (var file in Directory.GetFiles(dir, "Nexus-Harness-Setup-*.exe"))
            {
                if (file.Contains(keep, StringComparison.OrdinalIgnoreCase)) continue; // other computers of the owner can fetch it
                try { File.Delete(file); } catch { }
            }
        }
        try
        {
            foreach (var oldLog in Directory.GetFiles(Logs, "installer-*.log").OrderByDescending(File.GetLastWriteTimeUtc).Skip(5))
            {
                try { File.Delete(oldLog); } catch { }
            }
        }
        catch { }
        try
        {
            var backupsRoot = Path.Combine(Logs, "backups");
            if (Directory.Exists(backupsRoot))
            {
                foreach (var oldBackup in Directory.GetDirectories(backupsRoot).OrderByDescending(Path.GetFileName, StringComparer.Ordinal).Skip(5))
                {
                    try { Directory.Delete(oldBackup, recursive: true); } catch { }
                }
            }
        }
        catch { }
    }

    private static void VerifyHash(string path, string? expected)
    {
        using var file = File.OpenRead(path);
        if (!Convert.ToHexString(SHA256.HashData(file)).Equals(expected, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"Checksum mismatch: {Path.GetFileName(path)}.");
    }

    private static async Task ConfigureOptionalAsync(string root, string[] args)
    {
        var runtime = Path.Combine(root, "runtime");
        var warnings = new List<string>();
        if (args.Contains("--browser"))
            await Optional("Browser integration", async () =>
            {
                var browsers = new[] {
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe")
                };
                if (!browsers.Any(File.Exists))
                    await Require("winget.exe", ["install", "--id", "Google.Chrome", "--exact", "--source", "winget", "--accept-source-agreements", "--accept-package-agreements", "--silent", "--disable-interactivity"]);
            });
        if (args.Contains("--search"))
            await Optional("UFFS search service", () => InstallBrokerAsync(() => Path.Combine(runtime, "uffs-broker.exe")));
        await Task.WhenAll(
            Optional("Cua Driver sign-in startup", () => CuaSetup.EnsureServiceAsync(Path.Combine(runtime, "cua-driver.exe"))),
            RegisterAgentsAsync(root, Path.Combine(runtime, "node.exe"), Path.Combine(runtime, "cua-driver.exe"), Optional));
        foreach (var agent in new[] { "agents", "codex", "claude" })
            await Optional($"{agent} skill", () => { InstallSkill(root, agent, update: true); return Task.CompletedTask; });
        var warningsFile = Path.Combine(Logs, "setup-warnings.json");
        var temporary = warningsFile + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(warnings));
            File.Move(temporary, warningsFile, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Log($"Could not update setup warnings: {error.Message}");
        }
        finally { try { File.Delete(temporary); } catch (IOException) { } catch (UnauthorizedAccessException) { } }

        async Task Optional(string label, Func<Task> action)
        {
            try { await action(); }
            catch (Exception error)
            {
                var message = $"{label} is not ready: {error.Message}";
                lock (warnings) warnings.Add(message);
                Log(message);
            }
        }
    }

    private static async Task RegisterAgentsAsync(string root, string node, string driver, Func<string, Func<Task>, Task> optional)
    {
        await optional("New names of the servers and tools", async () => { await Require(node, [Path.Combine(root, "apps.mjs"), "rename"]); });
        await Task.WhenAll(new[] { "codex", "claude" }.Select(async agent =>
        {
            var tool = FindAgent(agent) ?? (agent == "codex" ? FindAppCodex(Local) : null);
            if (tool is not null) await optional($"{agent} MCP registration", async () =>
            {
                if (agent == "claude") await optional("Claude Code hooks", async () =>
                    { await Require(node, [Path.Combine(root, "nexus-hook.mjs"), "install"]); });
                // Reading is safe at the same time. Changes to an agent's settings file stay one after another.
                var reads = new[] { "computer", "desktop" }.ToDictionary(name => name, name =>
                    agent == "claude" && ReadClaudeRegistration(name) is { } saved ? Task.FromResult((ExitCode: 0, Output: saved)) : Run(tool, ["mcp", "get", name]));
                await Task.WhenAll(reads.Values);
                foreach (var (name, command) in new (string Name, string[] Command)[] {
                    ("computer", [node, Path.Combine(root, "jev-use", "start.mjs")]),
                    ("desktop", [driver, .. CuaSetup.AgentArguments])
                })
                {
                    var existing = await reads[name];
                    if (existing.ExitCode == 0)
                    {
                        if (name != "desktop" || !CuaSetup.IsPipeRegistration(existing.Output)) continue;
                        await Require(tool, agent == "claude" ? ["mcp", "remove", name, "-s", "user"] : ["mcp", "remove", name]);
                    }
                    string[] prefix = agent == "claude" ? ["mcp", "add", "-s", "user", name, "--"] : ["mcp", "add", name, "--"];
                    await Require(tool, [.. prefix, .. command]);
                }
            });
        }));
    }

    /// <summary>The user's saved Claude entry. The command line would also start the server to test it, which takes seconds.</summary>
    private static string? ReadClaudeRegistration(string name)
    {
        if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR"))) return null;
        try
        {
            using var settings = JsonDocument.Parse(File.ReadAllText(Path.Combine(Profile, ".claude.json")));
            var entry = settings.RootElement.GetProperty("mcpServers").GetProperty(name);
            return "Args: " + string.Join(" ", entry.GetProperty("args").EnumerateArray().Select(value => value.GetString()));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or KeyNotFoundException or InvalidOperationException) { return null; }
    }

    private static async Task InstallBrokerAsync(Func<string> executable)
    {
        if ((await Run(Path.Combine(Environment.SystemDirectory, "sc.exe"), ["query", "UffsAccessBroker"])).ExitCode == 0) return;
        using var broker = Process.Start(new ProcessStartInfo(executable(), "--install") { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden })
            ?? throw new InvalidOperationException("UFFS installer could not start.");
        await broker.WaitForExitAsync().WaitAsync(TimeSpan.FromMinutes(2));
        if (broker.ExitCode != 0) throw new InvalidOperationException($"UFFS installer returned {broker.ExitCode}.");
    }

    internal static void InstallSkill(string root, string agent, bool update, bool explicitRequest = false, string? profile = null)
    {
        var agentHome = Path.Combine(profile ?? Profile, "." + agent);
        var destination = Path.Combine(agentHome, "skills", "use-computer");
        if (!Directory.Exists(agentHome))
        {
            if (explicitRequest) Console.WriteLine($"{agent} not detected; skill installation skipped.");
            return;
        }
        var former = Path.Combine(agentHome, "skills", "shared-harness"); // its name up to 3.0
        if (File.Exists(Path.Combine(former, ".harness-managed")) && !Directory.Exists(destination)) Directory.Move(former, destination);
        var exists = Directory.Exists(destination);
        if (exists && !update)
        {
            Console.WriteLine($"{agent} use-computer skill already exists; preserved. Use -Update for a deliberate refresh.");
            return;
        }
        var marker = Path.Combine(destination, ".harness-managed");
        if (exists && (!File.Exists(marker) ||
            !string.Equals(File.ReadAllText(marker).Trim(), root, StringComparison.OrdinalIgnoreCase)))
        {
            if (explicitRequest) throw new InvalidOperationException("Existing skill was not managed by this installation; preserved.");
            return;
        }
        var source = Path.Combine(root, "skills", "use-computer");
        var staging = destination + "." + Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(Path.Combine(staging, "references"));
        try
        {
            File.Copy(Path.Combine(source, "SKILL.md"), Path.Combine(staging, "SKILL.md"));
            File.Copy(Path.Combine(source, "references", "tools.md"), Path.Combine(staging, "references", "tools.md"));
            File.WriteAllText(Path.Combine(staging, ".harness-managed"), root);
            if (exists)
            {
                Directory.CreateDirectory(Path.Combine(destination, "references"));
                File.Move(Path.Combine(staging, "references", "tools.md"), Path.Combine(destination, "references", "tools.md"), overwrite: true);
                File.Move(Path.Combine(staging, "SKILL.md"), Path.Combine(destination, "SKILL.md"), overwrite: true);
            }
            else Directory.Move(staging, destination);
        }
        finally { if (Directory.Exists(staging)) Directory.Delete(staging, recursive: true); }
        if (explicitRequest) Console.WriteLine($"Installed use-computer skill for {agent}.");
    }

    private static string? GetInstalledLocation(string destination) => UpdateState.Installed()
        .Where(i => !string.IsNullOrWhiteSpace(i.Location)).OrderByDescending(i => i.Matches(destination)).FirstOrDefault()?.Location;

    private static string? FindAgent(string name)
    {
        var candidate = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
            .Where(path => Path.IsPathFullyQualified(path))
            .SelectMany(path => new[] { Path.Combine(path, name + ".exe"), Path.Combine(path, name + ".cmd") })
            .FirstOrDefault(File.Exists);
        if (candidate is null) return null;
        return ResolveAgentTarget(candidate, name);
    }

    /// <summary>The Codex command inside the ChatGPT desktop app, which does not add it to PATH. Each app version has its own folder.</summary>
    internal static string? FindAppCodex(string local)
    {
        var bin = new DirectoryInfo(Path.Combine(local, "OpenAI", "Codex", "bin"));
        return bin.Exists
            ? bin.EnumerateDirectories().Select(version => new FileInfo(Path.Combine(version.FullName, "codex.exe")))
                .Where(file => file.Exists).MaxBy(file => file.LastWriteTimeUtc)?.FullName
            : null;
    }

    private static string ResolveAgentTarget(string candidate, string name)
    {
        try
        {
            var resolved = File.ResolveLinkTarget(candidate, returnFinalTarget: true)?.FullName;
            if (!string.IsNullOrWhiteSpace(resolved) && File.Exists(resolved)) return resolved;
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        if (candidate.Contains(@"\WinGet\Links\", StringComparison.OrdinalIgnoreCase) &&
            candidate.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
        {
            var packages = Path.Combine(Local, "Microsoft", "WinGet", "Packages");
            if (Directory.Exists(packages))
            {
                var match = Directory.EnumerateFiles(packages, name + ".exe", SearchOption.AllDirectories)
                    .FirstOrDefault();
                if (match is not null) return match;
            }
        }
        return candidate;
    }

    internal static async Task<string> Require(string command, string[] args)
    {
        var result = await Run(command, args);
        if (result.ExitCode != 0) throw new InvalidOperationException($"{Path.GetFileName(command)} returned {result.ExitCode}.");
        return result.Output.Trim();
    }

    internal static async Task<(int ExitCode, string Output)> Run(string command, string[] args, string? workingDirectory = null, int timeoutMinutes = 2)
    {
        var workingDir = Directory.Exists(Profile) ? Profile : Path.GetTempPath();
        var info = new ProcessStartInfo(command) { WorkingDirectory = workingDirectory ?? workingDir, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        if (command.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase))
        {
            if (args.Append(command).Any(value => value.IndexOfAny(['"', '%', '!', '\r', '\n']) >= 0))
                throw new ArgumentException("Unsupported characters in the agent registration command.");
            info.FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            info.Arguments = $"/d /v:off /s /c \"\"{command}\" {string.Join(" ", args.Select(value => $"\"{value}\""))}\"";
        }
        else foreach (var arg in args) info.ArgumentList.Add(arg);

        using var child = Process.Start(info) ?? throw new InvalidOperationException($"{Path.GetFileName(command)} could not start.");
        var stdout = child.StandardOutput.ReadToEndAsync();
        var stderr = child.StandardError.ReadToEndAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(timeoutMinutes));
        try { await child.WaitForExitAsync(deadline.Token); }
        catch (OperationCanceledException)
        {
            if (!child.HasExited) child.Kill(entireProcessTree: true);
            throw new TimeoutException($"{Path.GetFileName(command)} did not finish within two minutes.");
        }
        await stderr;
        return (child.ExitCode, await stdout);
    }

    private static async Task TimedAsync(string label, Func<Task> action)
    {
        var watch = Stopwatch.StartNew();
        try { await action(); }
        finally { Log($"{label}: {watch.Elapsed.TotalSeconds:F2}s"); }
    }

    private static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Logs);
            File.AppendAllText(Path.Combine(Logs, "setup.log"), $"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}

internal static class SetupPath
{
    internal static string Normalize(string path) => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));

    internal static string ValidateDestination(string path, string? installedPath = null)
    {
        if (!Path.IsPathFullyQualified(path)) throw new ArgumentException("Choose an absolute installation folder.");
        var root = Normalize(path);
        if (root.Equals(Path.GetPathRoot(root), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Choose a Nexus subfolder, not a drive root.");
        if (root.Split(Path.DirectorySeparatorChar).Contains("AppData", StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException("Choose an installation folder outside AppData.");
        if (File.Exists(root)) throw new ArgumentException("The installation path is an existing file.");
        for (var directory = new DirectoryInfo(root); directory is not null; directory = directory.Parent)
            if ((Directory.Exists(Path.Combine(directory.FullName, ".git")) || File.Exists(Path.Combine(directory.FullName, ".git")))
                && !CanUpgradeUnderDriveRoot(root, directory.FullName, installedPath))
                throw new ArgumentException("Cannot install Nexus into a Git working directory.");
        Directory.CreateDirectory(root);
        var probe = Path.Combine(root, $".nexus-write-test-{Guid.NewGuid():N}");
        using (new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }
        return root;
    }

    internal static bool CanUpgradeUnderDriveRoot(string destination, string ancestor, string? installedPath) =>
        !string.IsNullOrWhiteSpace(installedPath) && Path.IsPathFullyQualified(installedPath)
        && Normalize(destination).Equals(Normalize(installedPath), StringComparison.OrdinalIgnoreCase)
        && Normalize(ancestor).Equals(Normalize(Path.GetPathRoot(destination)!), StringComparison.OrdinalIgnoreCase);
}
