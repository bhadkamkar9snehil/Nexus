using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Nexus.Installation;

internal static partial class AutoUpdater
{
    private const string GitHubReleasesUrl = "https://api.github.com/repos/bhadkamkar9snehil/Nexus/releases?per_page=10";
    private static readonly string[] GitLabHosts = [UpdateState.GitLab, UpdateState.GitLabTailnet];
    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = true }) { Timeout = TimeSpan.FromSeconds(15) };

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo
    {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);

    [GeneratedRegex(@"^v?\d+\.\d+\.\d+$")]
    private static partial Regex SafeVersionRegex();

    internal static async Task<int> RunAsync(string[] args, string logsFolder)
    {
        var installMode = false;
        var dryRun = false;
        var noRecovery = false;
        string? file = null;
        string? installRoot = null;
        string? expectedSha256 = null;
        string? version = null;
        string? releasesJson = null;
        string? runsJson = null;
        string? installedVersion = null;
        int? idleSeconds = null;

        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--install": installMode = true; break;
                case "--dry-run": dryRun = true; break;
                case "--no-recovery": noRecovery = true; break;
                case "--current-user": break; // accepted from an older scheduled task; there is only one kind of install
                case "--file" when i + 1 < args.Length: file = args[++i]; break;
                case "--root" when i + 1 < args.Length: installRoot = args[++i]; break;
                case "--sha256" when i + 1 < args.Length: expectedSha256 = args[++i]; break;
                case "--version" when i + 1 < args.Length: version = args[++i]; break;
                case "--releases-json" when i + 1 < args.Length: releasesJson = args[++i]; break;
                case "--runs-json" when i + 1 < args.Length: runsJson = args[++i]; break;
                case "--installed-version" when i + 1 < args.Length: installedVersion = args[++i]; break;
                case "--idle-seconds" when i + 1 < args.Length && int.TryParse(args[++i], out var parsedIdle): idleSeconds = parsedIdle; break;
                default: throw new ArgumentException($"Unknown auto-update option: {args[i]}");
            }
        }

        Directory.CreateDirectory(logsFolder);
        var logFile = Path.Combine(logsFolder, "auto-update.log");
        var root = SetupPath.Normalize(installRoot ?? AppContext.BaseDirectory);

        if (installMode)
            return await ExecuteInstallAsync(root, logsFolder, logFile, file, version, noRecovery, expectedSha256);

        if (dryRun)
            return await CheckAndScheduleAsync(root, logsFolder, logFile, true, releasesJson, runsJson, installedVersion, idleSeconds);
        FileStream checkLock;
        try { checkLock = new FileStream(Path.Combine(logsFolder, "auto-update-check.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { return 0; }
        using (checkLock)
        {
            if (InstallTaskActive()) return 0;
            return await CheckAndScheduleAsync(root, logsFolder, logFile, false, releasesJson, runsJson, installedVersion, idleSeconds);
        }
    }

    private static void Log(string logFile, string message)
    {
        try
        {
            File.AppendAllText(logFile, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {message}{Environment.NewLine}");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static int Done(bool dryRun, string action, string reason, JsonObject? extra = null)
    {
        if (dryRun)
        {
            var obj = new JsonObject { ["action"] = action, ["reason"] = reason };
            if (extra is not null)
            {
                foreach (var kv in extra) obj[kv.Key] = kv.Value?.DeepClone();
            }
            Console.WriteLine(obj.ToJsonString());
        }
        return 0;
    }

    private static bool IsElevated()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    private static async Task<List<JsonNode?>> FetchReleasesAsync(string? releasesJson, string? token)
    {
        var all = new List<JsonNode?>();
        if (!string.IsNullOrEmpty(releasesJson))
        {
            if (JsonNode.Parse(await File.ReadAllTextAsync(releasesJson)) is JsonArray arr)
                all.AddRange(arr);
            return all;
        }

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(7));
        async Task<JsonArray?> Fetch(bool github)
        {
            try
            {
                if (!github) return JsonNode.Parse(await UpdateState.GetGitLabAsync($"/api/v4/projects/{UpdateState.ProjectPath}/releases?per_page=10", token, cts.Token)) as JsonArray;
                using var response = await UpdateState.RequestGitHubAsync(new Uri(GitHubReleasesUrl), TimeSpan.FromSeconds(7), cts.Token);
                response.EnsureSuccessStatusCode();
                return JsonNode.Parse(await response.Content.ReadAsStringAsync(cts.Token)) as JsonArray;
            }
            catch { return null; }
        }
        foreach (var rows in await Task.WhenAll(Fetch(true), Fetch(false))) if (rows is not null) all.AddRange(rows);
        return all;
    }

    internal sealed record CandidateRelease(string Tag, Version Version, string FileName, string Source, string UrlOrPath, string Sha256);

    internal static CandidateRelease? SelectLatestRelease(IEnumerable<JsonNode?> releases) => releases
        .Select(ReadCandidate).OfType<CandidateRelease>().OrderByDescending(r => r.Version).FirstOrDefault();

    private static CandidateRelease? ReadCandidate(JsonNode? row)
    {
        var tag = row?["tag_name"]?.GetValue<string>() ?? "";
        if (!SafeVersionRegex().IsMatch(tag) || !Version.TryParse(tag.TrimStart('v'), out var parsed)) return null;
        var filename = $"Nexus-Harness-Setup-{tag.TrimStart('v')}-windows-x64.exe";
        var github = row!["assets"] is JsonArray;
        var asset = UpdateState.ReadAsset(row, github, filename);
        if (asset.Sha256 is null || asset.Url is null) return null;
        if (github)
        {
            var expected = $"{UpdateState.GitHubDownloadPrefix}{tag}/{filename}";
            return asset.Url == expected ? new(tag, parsed, filename, "github", expected, asset.Sha256) : null;
        }
        return Uri.TryCreate(asset.Url, UriKind.Absolute, out var uri) && GitLabHosts.Contains(uri.GetLeftPart(UriPartial.Authority), StringComparer.OrdinalIgnoreCase)
            ? new(tag, parsed, filename, "gitlab", uri.PathAndQuery, asset.Sha256) : null;
    }

    private static async Task<int> CheckAndScheduleAsync(string root, string logsFolder, string logFile, bool dryRun,
        string? releasesJson, string? runsJson, string? installedVersion, int? idleSeconds)
    {
        var registration = UpdateState.SelectInstallation(root);
        var installed = !string.IsNullOrWhiteSpace(installedVersion) ? installedVersion : registration.Version;
        if (string.IsNullOrWhiteSpace(installed)) return Done(dryRun, "none", "not installed from an installer");
        if (string.IsNullOrWhiteSpace(installedVersion) && !registration.Matches(root))
            return Done(dryRun, "none", "this copy is not the installed one");

        if (!UpdateState.AutoUpdate(logsFolder)) return Done(dryRun, "none", "automatic updates are switched off");

        var token = UpdateState.ReadGitLabToken(logsFolder)?.Trim();
        var releases = await FetchReleasesAsync(releasesJson, token);
        if (releases.Count == 0) return Done(dryRun, "none", "GitHub and GitLab releases are unreachable");

        var latest = SelectLatestRelease(releases);
        if (latest is null) return Done(dryRun, "none", "no release with an installer and a checksum");
        if (!Version.TryParse(installed.Split('-')[0], out var installedParsed) || latest.Version <= installedParsed)
            return Done(dryRun, "none", $"already on {installed}");

        var stagedDir = Path.Combine(logsFolder, "staged");
        var staged = Path.Combine(stagedDir, latest.FileName);
        if (!dryRun)
        {
            Directory.CreateDirectory(stagedDir);
            foreach (var oldExe in Directory.GetFiles(stagedDir, "Nexus-Harness-Setup-*.exe"))
            {
                if (!oldExe.Equals(staged, StringComparison.OrdinalIgnoreCase))
                    try { File.Delete(oldExe); } catch { }
            }
            PruneStaleDownloads(stagedDir, staged, DateTime.UtcNow.AddDays(-7));
            try
            {
                await UpdateState.DownloadInstallerAsync(latest.Tag, latest.Source, latest.UrlOrPath, staged, latest.Sha256, token);
                Log(logFile, $"Verified {latest.FileName}");
            }
            catch (Exception error)
            {
                Log(logFile, "Installer download failed: " + error.GetType().Name);
                return Done(dryRun, "none", "download failed; saved bytes retained when valid");
            }

        }

        // Quiet-moment checks: no running tool calls, owner idle >= 300s, no setup running.
        JsonArray? runsArr = null;
        try
        {
            if (!string.IsNullOrEmpty(runsJson))
                runsArr = JsonNode.Parse(await File.ReadAllTextAsync(runsJson)) as JsonArray;
            else
            {
                using var runsCts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                var body = await Http.GetStringAsync("http://127.0.0.1:8769/runs", runsCts.Token);
                runsArr = JsonNode.Parse(body) as JsonArray;
            }
        }
        catch { }

        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (runsArr is not null && runsArr.Any(r => r?["status"]?.GetValue<string>() == "running" &&
            (nowMs - (r["started"]?.GetValue<long>() ?? 0)) < 150_000))
            return Done(dryRun, "wait", "a tool call is running", new JsonObject { ["latest"] = latest.Tag });

        var idle = idleSeconds ?? -1;
        if (idle < 0)
        {
            var info = new LastInputInfo { cbSize = (uint)Marshal.SizeOf<LastInputInfo>() };
            idle = GetLastInputInfo(ref info) ? Math.Max(0, unchecked(Environment.TickCount - (int)info.dwTime) / 1000) : 0;
        }
        if (IdleWaitReason(UacWillAsk(), idle) is { } reason)
            return Done(dryRun, "wait", reason, new JsonObject { ["latest"] = latest.Tag });

        if (FailedRecently(logsFolder, latest.Tag))
            return Done(dryRun, "wait", "this version failed or was declined within the last day; use Update now to retry", new JsonObject { ["latest"] = latest.Tag });

        if (Process.GetProcesses().Any(p => p.ProcessName.StartsWith("Nexus-Harness-Setup", StringComparison.OrdinalIgnoreCase)))
            return Done(dryRun, "wait", "an installer is already running");

        if (dryRun) return Done(dryRun, "install", "quiet moment", new JsonObject { ["latest"] = latest.Tag, ["installed"] = installed });

        await UpdateState.BackupSecretsAsync(root, logsFolder, installed);

        var arguments = $"auto-update --install --file \"{staged}\" --version {latest.Tag} --sha256 {latest.Sha256} --root \"{root.TrimEnd('\\')}\"";
        try
        {
            // Setup shuts down whatever runs a file it replaces, so the helper that waits for it runs from a copy
            // outside the installation. Without this it died mid-update and left no receipt.
            var helperDir = Path.Combine(logsFolder, "update-helper");
            Directory.CreateDirectory(helperDir);
            var helperExe = Path.Combine(helperDir, "Nexus.UpdateHelper.exe");
            // The Windows-subsystem apphost does not open a console in the interactive session.
            File.Copy(Path.Combine(root, "Nexus.UpdateHelper.exe"), helperExe, overwrite: true);
            ScheduleAndStartInstallTask(helperExe, arguments, helperDir);
        }
        catch (Exception ex)
        {
            Log(logFile, $"Could not schedule the verified Nexus update: {ex.Message}");
            return 1;
        }
        Log(logFile, $"Starting the update from {installed} to {latest.Tag}");
        return 0;
    }

    // Always created and run with normal rights, so the monitor can always replace it. Only Setup itself is elevated.
    private const string InstallTaskName = "Nexus-Update";

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(Microsoft.Win32.SafeHandles.SafeAccessTokenHandle token, int informationClass,
        out int information, int length, out int returnedLength);

    // A normal scheduled task uses the limited token even if the caller is elevated.
    // TokenElevationTypeFull (2) and Limited (3) both identify a split administrator token.
    internal static bool RequiresInteractiveElevation(int tokenType, bool elevated, int? consentAdmin) =>
        tokenType is 2 or 3 ? consentAdmin != 0 : !elevated;

    internal static string? IdleWaitReason(bool approvalRequired, int idle) => approvalRequired
        ? idle > 60 ? "waiting for the owner, who must approve the administrator request" : null
        : idle < 300 ? $"the owner is active (idle {idle}s)" : null;

    internal static bool UacWillAsk()
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!GetTokenInformation(identity.AccessToken, 18, out var type, sizeof(int), out _)) return true;
        using var policy = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System");
        return RequiresInteractiveElevation(type, IsElevated(), policy?.GetValue("ConsentPromptBehaviorAdmin") as int?);
    }

    private static bool InstallTaskActive()
    {
        try
        {
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", throwOnError: true)!)!;
            service.Connect();
            dynamic task = service.GetFolder(@"\").GetTask(InstallTaskName);
            return (int)task.State is 2 or 4; // queued or running
        }
        catch (Exception ex) when ((ex is COMException or FileNotFoundException) && ex.HResult == unchecked((int)0x80070002)) { return false; }
    }

    private static bool FailedRecently(string logsFolder, string tag)
    {
        try
        {
            var receipt = JsonNode.Parse(File.ReadAllText(Path.Combine(logsFolder, "last-install-receipt.json")));
            return receipt?["version"]?.GetValue<string>() == tag && receipt["exitCode"]?.GetValue<int>() != 0 &&
                DateTimeOffset.UtcNow - DateTimeOffset.Parse(receipt["recordedAtUtc"]!.GetValue<string>()) < TimeSpan.FromHours(24);
        }
        catch { return false; }
    }

    private static void ScheduleAndStartInstallTask(string exePath, string arguments, string workingDir)
    {
        using var identity = WindowsIdentity.GetCurrent();
        dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", throwOnError: true)!)!;
        service.Connect();
        dynamic folder = service.GetFolder(@"\");
        dynamic definition = service.NewTask(0);
        definition.Principal.UserId = identity.Name;
        definition.Principal.LogonType = 3; // Interactive
        definition.Principal.RunLevel = 0; // Limited; the installer alone requests elevation.
        definition.Settings.MultipleInstances = 2; // Ignore a duplicate start.
        definition.Settings.DisallowStartIfOnBatteries = false;
        definition.Settings.StopIfGoingOnBatteries = false;
        definition.Settings.ExecutionTimeLimit = "PT30M";
        dynamic action = definition.Actions.Create(0);
        action.Path = exePath;
        action.Arguments = arguments;
        action.WorkingDirectory = workingDir;
        dynamic task = folder.RegisterTaskDefinition(InstallTaskName, definition, 6, identity.Name, null, 3, null);
        task.Run(null);
    }

    internal static void PruneStaleDownloads(string stagedDir, string currentInstaller, DateTime cutoffUtc)
    {
        foreach (var pattern in new[] { "Nexus-Harness-Setup-*.exe.download.lock", "Nexus-Harness-Setup-*.exe.*.partial" })
        foreach (var artifact in Directory.EnumerateFiles(stagedDir, pattern))
        {
            if (artifact.StartsWith(currentInstaller + ".", StringComparison.OrdinalIgnoreCase)) continue;
            if (File.GetLastWriteTimeUtc(artifact) >= cutoffUtc) continue;
            try { File.Delete(artifact); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    private static async Task<int> ExecuteInstallAsync(string root, string logsFolder, string logFile, string? file, string? version, bool noRecovery, string? expectedSha256)
    {
        var safeVersion = version is not null && SafeVersionRegex().IsMatch(version) ? version.TrimStart('v') : "unknown";
        var installerLog = Path.Combine(logsFolder, $"installer-{safeVersion}-{DateTime.Now:yyyyMMdd-HHmmss}.log");
        var resultCode = 1;
        var installerExitCode = -1;
        var monitorReady = false;
        var recovery = new UpdateRecovery(root, logsFolder, noRecovery, message => Log(logFile, message));

        try
        {
            if (string.IsNullOrWhiteSpace(file) || !File.Exists(file))
                throw new InvalidOperationException("The staged Nexus installer is missing.");
            if (safeVersion == "unknown")
                throw new InvalidOperationException("Invalid target Nexus version.");
            if (!UpdateState.SelectInstallation(root).Matches(root))
                throw new InvalidOperationException("The update target does not match the registered Nexus installation.");

            // Older one-off tasks did not carry a checksum. New tasks always do.
            if (expectedSha256 is not null &&
                !string.Equals(await UpdateState.FileSha256Async(file), expectedSha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The staged installer no longer matches the published checksum.");

            await recovery.CaptureAsync();
            Log(logFile, $"Installing {version}; installer diagnostic log: {installerLog}");
            // One kind of install: Setup requires administrator rights and raises the UAC request itself.
            var start = new ProcessStartInfo(file)
            {
                UseShellExecute = true, Verb = "runas",
                WorkingDirectory = root,
            };
            foreach (var arg in new[] { "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", $"/DIR={root.TrimEnd('\\')}", $"/LOG={installerLog}" })
                start.ArgumentList.Add(arg);

            using var proc = Process.Start(start) ?? throw new InvalidOperationException("Could not start the Nexus installer.");
            await proc.WaitForExitAsync();
            installerExitCode = proc.ExitCode;
            resultCode = installerExitCode;
            Log(logFile, $"Installer finished with exit code {resultCode}; log: {installerLog}");

            if (resultCode == 0)
            {
                var registration = UpdateState.SelectInstallation(root);
                var failure = await VerifyInstallAsync(registration, root, safeVersion,
                    () => new MonitorInstallation(root, logsFolder).WaitHealthyAsync(TimeSpan.FromSeconds(20)));
                monitorReady = failure is null;
                resultCode = monitorReady ? 0 : 1;
                Log(logFile, failure ?? $"Installed Nexus version and running managed monitor verified: {safeVersion}");
            }
        }
        catch (Exception ex)
        {
            Log(logFile, $"Installer execution failed: {ex.Message}");
            resultCode = 1;
        }
        finally
        {
            await recovery.CompleteAsync(resultCode == 0);
            if (resultCode == 0)
            {
                try
                {
                    var stagedDir = Path.Combine(logsFolder, "staged");
                    if (!string.IsNullOrEmpty(file) && File.Exists(file) &&
                        SetupPath.Normalize(Path.GetDirectoryName(file)!).Equals(SetupPath.Normalize(stagedDir), StringComparison.OrdinalIgnoreCase))
                        File.Delete(file);
                }
                catch { }
            }
            if (!SaveReceipt(logsFolder, logFile, version ?? "unknown", resultCode, monitorReady, installerLog, installerExitCode, recovery.Receipt)) resultCode = 1;
            try
            {
                dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", throwOnError: true)!)!;
                service.Connect();
                service.GetFolder(@"\").DeleteTask(InstallTaskName, 0);
            }
            catch { }
        }
        return resultCode;
    }

    internal static async Task<string?> VerifyInstallAsync(UpdateState.Installation registration, string root, string version, Func<Task<bool>> monitorHealthy)
    {
        if (registration.Version != version || !registration.Matches(root))
            return $"Installer exited successfully, but installed version was not verified (registered: {registration.Version})";
        return await monitorHealthy() ? null : "Installed version matches, but the managed Nexus monitor or its scheduled task is not healthy.";
    }

    internal static bool SaveReceipt(string logsFolder, string logFile, string version, int exitCode, bool monitorReady, string installerLog, int installerExitCode, JsonObject recovery)
    {
        var receipt = new JsonObject
        {
            ["version"] = version,
            ["recordedAtUtc"] = DateTimeOffset.UtcNow.ToString("o"),
            ["exitCode"] = exitCode,
            ["installerExitCode"] = installerExitCode,
            ["monitorVerified"] = monitorReady,
            ["installerLog"] = installerLog,
            ["recovery"] = recovery
        };
        var receiptFile = Path.Combine(logsFolder, "last-install-receipt.json");
        var tempFile = $"{receiptFile}.{Guid.NewGuid():N}.tmp";
        try
        {
            File.WriteAllText(tempFile, receipt.ToJsonString(), new UTF8Encoding(false));
            File.Move(tempFile, receiptFile, overwrite: true);
            return true;
        }
        catch (Exception ex) { Log(logFile, $"Could not save installer receipt: {ex.GetType().Name}"); return false; }
        finally { try { File.Delete(tempFile); } catch { } }
    }
}
