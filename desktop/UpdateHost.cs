using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Nexus.Installation;

namespace Nexus.Desktop;

/// <summary>Updates from GitHub and GitLab releases: check sources in parallel, list versions with source and changelog, install or roll back to any release, push-triggered checks. Requests arrive over WebView2 messaging.</summary>
public sealed partial class UpdateHost(string root)
{
    private const string GitHubApi = "https://api.github.com/repos/bhadkamkar9snehil/Nexus/releases?per_page=30";
    private static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus");
    private static string TokenFile => UpdateState.TokenFile(Folder);
    private readonly string _root = root;
    private readonly System.Threading.SemaphoreSlim _installGate = new(1, 1);

    public string? NotifiedTag { get; private set; }

    public static string? CurrentVersion() => UpdateState.SelectInstallation().Version;
    private bool IsInstalledHere() => UpdateState.SelectInstallation(_root).Matches(_root);

    private static bool Newer(string tag, string? current) =>
        Version.TryParse(tag.TrimStart('v'), out var a) && (!Version.TryParse(current, out var b) || a > b);

    private static Version ParseTagVersion(string tag) =>
        Version.TryParse(tag.TrimStart('v'), out var v) ? v : new Version(0, 0, 0);

    public record Release(string Tag, string Name, string Date, string Notes, string? InstallerUrl, string? Sha256, string Source);

    public record ReleasesResult(List<Release> Releases, string? GitHubError, string? GitLabError);

    public static async Task<List<Release>> GitLabReleasesAsync()
    {
        var rows = JsonNode.Parse(await UpdateState.GetGitLabAsync($"/api/v4/projects/{UpdateState.ProjectPath}/releases?per_page=30", UpdateState.ReadGitLabToken(Folder)))!.AsArray();
        return rows.Select(r => ReadRelease(r!, false)).ToList();
    }

    public static async Task<List<Release>> GitHubReleasesAsync()
    {
        using var response = await UpdateState.RequestGitHubAsync(new Uri(GitHubApi), TimeSpan.FromSeconds(6));
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"GitHub returned HTTP {(int)response.StatusCode}.");
        var rows = JsonNode.Parse(await response.Content.ReadAsStringAsync())!.AsArray();
        return rows.Select(r => ReadRelease(r!, true)).ToList();
    }

    private static Release ReadRelease(JsonNode row, bool github)
    {
        var asset = UpdateState.ReadAsset(row, github);
        var notes = row[github ? "body" : "description"]?.GetValue<string>() ?? "";
        var date = row[github ? "published_at" : "released_at"]?.GetValue<string>() ?? (github ? row["created_at"]?.GetValue<string>() : null) ?? "";
        return new(row["tag_name"]!.GetValue<string>(), row["name"]?.GetValue<string>() ?? "", date, notes, asset.Url, asset.Sha256, github ? "github" : "gitlab");
    }

    public static async Task<ReleasesResult> FetchAllReleasesAsync()
    {
        async Task<(List<Release> List, string? Error)> TryFetch(Func<Task<List<Release>>> fn, string fallback)
        {
            try { return (await fn(), null); }
            catch (Exception ex) { return ([], string.IsNullOrWhiteSpace(ex.Message) ? fallback : ex.Message); }
        }

        var githubTask = TryFetch(GitHubReleasesAsync, "GitHub is unavailable.");
        var gitlabTask = TryFetch(GitLabReleasesAsync, "GitLab is unavailable.");
        await Task.WhenAll(githubTask, gitlabTask);

        var (gh, ghErr) = await githubTask;
        var (gl, glErr) = await gitlabTask;
        if (ghErr is not null && glErr is not null)
            throw new InvalidOperationException($"{ghErr} {glErr}");

        var combined = gh.Concat(gl)
            .OrderByDescending(r => ParseTagVersion(r.Tag))
            .ThenBy(r => r.Source, StringComparer.Ordinal)
            .ToList();
        return new ReleasesResult(combined, ghErr, glErr);
    }

    public static async Task<List<Release>> ReleasesAsync() => (await FetchAllReleasesAsync()).Releases;

    /// <summary>Checks for a newer release; returns its tag when it has not been announced yet.</summary>
    public async Task<string?> CheckAsync()
    {
        var latest = (await ReleasesAsync()).FirstOrDefault(r => r.InstallerUrl is not null && r.Sha256 is not null);
        if (latest is null || !Newer(latest.Tag, CurrentVersion()) || latest.Tag == NotifiedTag) return null;
        NotifiedTag = latest.Tag;
        return latest.Tag;
    }

    public async Task<JsonObject> HandleAsync(JsonElement request, Action<JsonObject> notify)
    {
        var id = request.TryGetProperty("id", out var i) ? i.GetInt32() : 0;
        string Text(string n) => request.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        var reply = new JsonObject { ["id"] = id, ["ok"] = true };
        try
        {
            switch (Text("type"))
            {
                case "updates.list":
                    var current = CurrentVersion();
                    reply["current"] = current;
                    reply["tokenSaved"] = File.Exists(TokenFile);
                    reply["autoUpdate"] = UpdateState.AutoUpdate(Folder);
                    reply["autoUpdateAvailable"] = IsInstalledHere();
                    var result = await FetchAllReleasesAsync();
                    reply["sources"] = new JsonObject
                    {
                        ["github"] = new JsonObject { ["ok"] = result.GitHubError is null, ["error"] = result.GitHubError },
                        ["gitlab"] = new JsonObject { ["ok"] = result.GitLabError is null, ["error"] = result.GitLabError }
                    };
                    reply["releases"] = new JsonArray(result.Releases.Select(r => (JsonNode)new JsonObject
                    {
                        ["tag"] = r.Tag, ["name"] = r.Name, ["date"] = r.Date, ["notes"] = r.Notes,
                        ["source"] = r.Source,
                        ["installable"] = r.InstallerUrl is not null && r.Sha256 is not null,
                        ["isCurrent"] = current is not null && r.Tag.TrimStart('v') == current,
                        ["newer"] = Newer(r.Tag, current)
                    }).ToArray());
                    break;
                case "updates.saveToken":
                    var token = Text("token").Trim();
                    if (token.Length < 8 || token.Any(char.IsWhiteSpace)) { reply["ok"] = false; reply["message"] = "Enter a valid access token."; break; }
                    Directory.CreateDirectory(Folder);
                    File.WriteAllBytes(TokenFile, ProtectedData.Protect(Encoding.UTF8.GetBytes(token), null, DataProtectionScope.CurrentUser));
                    reply["message"] = "Token saved for this Windows account.";
                    break;
                case "updates.install":
                    var requestedTag = Text("tag");
                    var requestedSource = Text("source");
                    void Progress(string message, int? percent = null, UpdateState.DownloadMetrics? metrics = null) => notify(new JsonObject
                    {
                        ["type"] = "updateProgress", ["tag"] = requestedTag, ["source"] = requestedSource, ["message"] = message,
                        ["percent"] = percent,
                        ["receivedBytes"] = metrics?.ReceivedBytes,
                        ["totalBytes"] = metrics?.TotalBytes,
                        ["bytesPerSecond"] = metrics?.BytesPerSecond is double bps ? Math.Round(bps) : null,
                        ["etaSeconds"] = metrics?.EtaSeconds
                    });
                    Progress("Looking up the release");
                    var allReleases = await ReleasesAsync();
                    var release = (!string.IsNullOrEmpty(requestedSource)
                        ? allReleases.FirstOrDefault(r => r.Tag == requestedTag && r.Source == requestedSource)
                        : allReleases.FirstOrDefault(r => r.Tag == requestedTag && r.InstallerUrl is not null && r.Sha256 is not null)
                            ?? allReleases.FirstOrDefault(r => r.Tag == requestedTag))
                        ?? throw new InvalidOperationException("That release was not found.");
                    reply["message"] = await InstallAsync(release, Progress);
                    break;
                case "updates.autoUpdate":
                    if (!IsInstalledHere()) throw new InvalidOperationException("Automatic updates require an installed copy of Nexus.");
                    var enabled = request.GetProperty("enabled").GetBoolean();
                    UpdateState.SaveAutoUpdate(Folder, enabled);
                    reply["autoUpdate"] = enabled;
                    break;
                case "updates.webhook":
                    var secret = (await File.ReadAllTextAsync(Path.Combine(_root, "secrets", "webhook-secret.txt"))).Trim();
                    var ip = (await Dns.GetHostAddressesAsync(Dns.GetHostName())).FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a));
                    reply["url"] = $"http://{ip}:8770/gitlab-webhook";
                    reply["secret"] = secret;
                    break;
                default: reply["ok"] = false; reply["message"] = "Unknown request."; break;
            }
        }
        catch (Exception ex) { reply["ok"] = false; reply["message"] = ex.Message; }
        return reply;
    }

    private async Task<string> InstallAsync(Release release, Action<string, int?, UpdateState.DownloadMetrics?> progress)
    {
        if (!await _installGate.WaitAsync(0)) throw new InvalidOperationException("An update is already in progress.");
        try
        {
            return await LaunchInstallerAsync(release, progress);
        }
        finally { _installGate.Release(); }
    }

    private async Task<string> LaunchInstallerAsync(Release release, Action<string, int?, UpdateState.DownloadMetrics?> progress)
    {
        if (release.InstallerUrl is null || release.Sha256 is null) throw new InvalidOperationException("That release has no installer with a published checksum, so it is not installed.");
        var asset = new Uri(release.InstallerUrl);
        if (release.Source == "github")
        {
            if (asset.Scheme != Uri.UriSchemeHttps || !release.InstallerUrl.StartsWith(UpdateState.GitHubDownloadPrefix + release.Tag + "/", StringComparison.Ordinal))
                throw new InvalidOperationException("GitHub installer assets must come from the configured GitHub repository.");
        }
        else if (asset.GetLeftPart(UriPartial.Authority) is not (UpdateState.GitLab or UpdateState.GitLabTailnet))
        {
            throw new InvalidOperationException("Installer assets must be hosted by the configured GitLab server.");
        }
        var directory = Path.Combine(Folder, "staged");
        Directory.CreateDirectory(directory);
        var file = Path.Combine(directory, Path.GetFileName(asset.AbsolutePath));
        progress("Downloading the installer", null, null);
        await UpdateState.DownloadInstallerAsync(release.Tag, release.Source, release.Source == "gitlab" ? asset.PathAndQuery : release.InstallerUrl,
            file, release.Sha256, UpdateState.ReadGitLabToken(Folder), progress);
        // Installing an older version by hand is a rollback: stop the updater from putting the newer one straight back.
        if (!Newer(release.Tag, CurrentVersion())) UpdateState.SaveAutoUpdate(Folder, false);
        // Keep the keys and tool assignments so a bad version can be rolled back without re-entering them.
        await UpdateState.BackupSecretsAsync(_root, Folder, CurrentVersion() ?? "source");
        progress("Opening Nexus Setup", null, null);
        var log = Path.Combine(Folder, "manual-update.log");
        var start = new ProcessStartInfo(file) { UseShellExecute = true, Verb = "runas" };
        foreach (var argument in new[] { "/SP-", "/NORESTART", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", $"/LOG={log}" })
            start.ArgumentList.Add(argument);
        using var installer = Process.Start(start) ?? throw new InvalidOperationException("Nexus Setup could not start.");
        progress("Follow the Nexus Setup window to continue", null, null);
        await installer.WaitForExitAsync();
        if (installer.ExitCode != 0)
            throw new InvalidOperationException($"Setup ended with code {installer.ExitCode}. You can try Update now again. Details are in %LOCALAPPDATA%\\Nexus\\manual-update.log.");
        if (CurrentVersion() != release.Tag.TrimStart('v'))
            throw new InvalidOperationException("Setup closed, but Windows has not registered the selected Nexus version.");
        try { File.Delete(file); } catch { }
        try
        {
            var backupsRoot = Path.Combine(Folder, "backups");
            if (Directory.Exists(backupsRoot))
            {
                foreach (var oldBackup in Directory.GetDirectories(backupsRoot).OrderByDescending(Path.GetFileName, StringComparer.Ordinal).Skip(5))
                    Directory.Delete(oldBackup, recursive: true);
            }
        }
        catch { }
        return $"Nexus {release.Tag} is installed.";
    }
}
