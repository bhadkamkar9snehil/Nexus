using System.IO;
using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.Win32;

namespace Nexus.Installation;

// Shared source, compiled into both Setup and Desktop. Windows and the existing
// per-user files remain authoritative; no new database or background process.
internal static class UpdateState
{
    private static readonly HttpClient Http = new(QuickConnect.Handler(redirect: false)) { Timeout = TimeSpan.FromMinutes(15) };
    internal const string GitLab = "http://10.2.6.112:8080";
    internal const string GitLabTailnet = "http://100.110.236.122:8080";
    internal const string GitHubDownloadPrefix = "https://github.com/bhadkamkar9snehil/Nexus/releases/download/";
    internal const string ProjectPath = "ssm%2Fshared-computer-use";
    internal const string UninstallSubkey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{E41F1F1C-57B8-49BB-B11D-79DC2A9A0622}_is1";
    internal static string TokenFile(string folder) => Path.Combine(folder, "gitlab-token.bin");
    private static string StateFile(string folder) => Path.Combine(folder, "updates.json");

    internal sealed record Installation(string? Version, string? Location, string? Hive = null)
    {
        internal bool Matches(string? root) =>
            Path.IsPathFullyQualified(root ?? "") && Path.IsPathFullyQualified(Location ?? "") &&
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(Location!))
                .Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(root!)), StringComparison.OrdinalIgnoreCase);
        internal Version Parsed => System.Version.TryParse(Version?.Split('-')[0], out var v) ? v : new Version(0, 0, 0);
    }

    internal static IEnumerable<Installation> Installed()
    {
        foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser })
        {
            using var key = hive.OpenSubKey(UninstallSubkey);
            if (key is not null) yield return new Installation(key.GetValue("DisplayVersion") as string, key.GetValue("InstallLocation") as string, hive.Name == Registry.LocalMachine.Name ? "HKLM" : "HKCU");
        }
    }

    internal static Installation SelectInstallation(string? root = null) =>
        Installed().OrderByDescending(i => i.Matches(root)).ThenByDescending(i => i.Parsed).FirstOrDefault() ?? new(null, null);

    internal static bool AutoUpdate(string folder)
    {
        try { return JsonNode.Parse(File.ReadAllText(StateFile(folder)))?["autoUpdate"]?.GetValue<bool>() != false; }
        catch { return true; }
    }

    internal static void SaveAutoUpdate(string folder, bool enabled)
    {
        Directory.CreateDirectory(folder);
        var path = StateFile(folder);
        var staged = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(staged, new JsonObject { ["autoUpdate"] = enabled }.ToJsonString());
            File.Move(staged, path, true);
        }
        finally { try { File.Delete(staged); } catch { } }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(ref DataBlob dataIn, IntPtr description, IntPtr optionalEntropy, IntPtr reserved, IntPtr promptStruct, int flags, out DataBlob dataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(ref DataBlob dataIn, string? description, IntPtr optionalEntropy, IntPtr reserved, IntPtr promptStruct, int flags, out DataBlob dataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    internal static string? ReadGitLabToken(string folder)
    {
        try { return DecodeSecret(File.ReadAllBytes(TokenFile(folder)), Encoding.UTF8); }
        catch { return null; }
    }

    internal static string TypeSafeKeyPath(string root, string alias)
    {
        if (!Regex.IsMatch(alias, "\\A[a-zA-Z0-9_-]{1,40}\\z")) throw new ArgumentException("Invalid key alias.");
        return Path.Combine(root, "secrets", alias + ".xml");
    }

    internal static string ReadTypeSafeKey(string root, string alias)
    {
        XNamespace cli = "http://schemas.microsoft.com/powershell/2004/04";
        var xml = XDocument.Load(TypeSafeKeyPath(root, alias));
        var encrypted = xml.Root?.Element(cli + "SS")?.Value ?? throw new InvalidDataException("Invalid key file.");
        return DecodeSecret(Convert.FromHexString(encrypted), Encoding.Unicode);
    }

    internal static void SaveTypeSafeKey(string root, string alias, string key)
    {
        if (string.IsNullOrWhiteSpace(key) || key.IndexOfAny(['\r', '\n']) >= 0)
            throw new ArgumentException("Enter a valid API key.");
        var path = TypeSafeKeyPath(root, alias);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var plain = Encoding.Unicode.GetBytes(key);
        var staged = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            XNamespace cli = "http://schemas.microsoft.com/powershell/2004/04";
            var encrypted = Convert.ToHexString(TransformSecret(plain, protect: true));
            new XElement(cli + "Objs", new XAttribute("Version", "1.1.0.1"), new XElement(cli + "SS", encrypted)).Save(staged);
            File.Move(staged, path, overwrite: true);
        }
        finally { CryptographicOperations.ZeroMemory(plain); File.Delete(staged); }
    }

    private static string DecodeSecret(byte[] encrypted, Encoding encoding)
    {
        var plain = TransformSecret(encrypted, protect: false);
        try { return encoding.GetString(plain); }
        finally { CryptographicOperations.ZeroMemory(plain); }
    }

    private static byte[] TransformSecret(byte[] bytes, bool protect)
    {
        var handle = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try
        {
            var input = new DataBlob { cbData = bytes.Length, pbData = handle.AddrOfPinnedObject() };
            const int noUi = 1;
            var succeeded = protect
                ? CryptProtectData(ref input, null, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, noUi, out var output)
                : CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, noUi, out output);
            if (!succeeded) throw new InvalidDataException("Windows could not protect or decrypt the key for this account.");
            try
            {
                var result = new byte[output.cbData];
                Marshal.Copy(output.pbData, result, 0, result.Length);
                if (!protect) for (var i = 0; i < result.Length; i++) Marshal.WriteByte(output.pbData, i, 0);
                return result;
            }
            finally { LocalFree(output.pbData); }
        }
        finally { handle.Free(); }
    }

    internal static async Task<HttpResponseMessage> RequestGitLabAsync(string path, string? token, TimeSpan? perHostTimeout = null, CancellationToken outerToken = default, long offset = 0)
    {
        using var raceCts = CancellationTokenSource.CreateLinkedTokenSource(outerToken);
        var hosts = new[] { GitLab, GitLabTailnet };

        async Task<HttpResponseMessage> ProbeAsync(string host)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, host + path);
            if (!string.IsNullOrEmpty(token)) request.Headers.Add("PRIVATE-TOKEN", token);
            if (offset > 0) request.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(offset, null);
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(raceCts.Token);
            timeoutCts.CancelAfter(perHostTimeout ?? TimeSpan.FromSeconds(5));
            return await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeoutCts.Token);
        }

        var pending = hosts.Select(ProbeAsync).ToList();
        while (pending.Count > 0)
        {
            var finished = await Task.WhenAny(pending);
            pending.Remove(finished);
            try
            {
                var response = await finished;
                if (!response.IsSuccessStatusCode && pending.Count > 0) { response.Dispose(); continue; }
                raceCts.Cancel();
                foreach (var other in pending) _ = other.ContinueWith(t => { if (t.IsCompletedSuccessfully) t.Result.Dispose(); }, TaskScheduler.Default);
                return response;
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException && !outerToken.IsCancellationRequested)
            {
                // This host failed or timed out; let the other host finish if still running.
            }
        }
        throw new InvalidOperationException("GitLab is unavailable.");
    }

    internal static async Task<string> GetGitLabAsync(string path, string? token, CancellationToken ct = default)
    {
        using var response = await RequestGitLabAsync(path, token, outerToken: ct);
        if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.NotFound)
            throw new InvalidOperationException("GitLab refused the request. Save a GitLab access token with read_api scope below.");
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync(ct);
    }

    internal static async Task<HttpResponseMessage> RequestGitHubAsync(Uri uri, TimeSpan timeout, CancellationToken outerToken = default, long offset = 0)
    {
        var current = uri;
        for (var hop = 0; hop < 6; hop++)
        {
            if (current.Scheme != Uri.UriSchemeHttps)
                throw new InvalidOperationException("GitHub asset redirects must use HTTPS.");
            using var request = new HttpRequestMessage(HttpMethod.Get, current);
            request.Headers.Add("User-Agent", "Nexus-Harness-Updater");
            if (offset > 0) request.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(offset, null);
            if (current.Host.Equals("api.github.com", StringComparison.OrdinalIgnoreCase))
                request.Headers.Add("Accept", "application/vnd.github+json");
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(outerToken);
            timeoutCts.CancelAfter(timeout);
            var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeoutCts.Token);
            if ((int)response.StatusCode is 301 or 302 or 303 or 307 or 308 && response.Headers.Location is { } location)
            {
                response.Dispose();
                current = location.IsAbsoluteUri ? location : new Uri(current, location);
                continue;
            }
            return response;
        }
        throw new InvalidOperationException("Too many redirects while contacting GitHub.");
    }

    internal sealed record DownloadMetrics(long ReceivedBytes, long? TotalBytes, double? BytesPerSecond, int? EtaSeconds);

    internal sealed record ReleaseAsset(string? Url, string? Sha256);

    internal static ReleaseAsset ReadAsset(JsonNode row, bool github, string? exactFilename = null)
    {
        var tag = row["tag_name"]?.GetValue<string>() ?? "";
        var assets = github ? row["assets"] as JsonArray : (row["assets"] as JsonObject)?["links"] as JsonArray;
        var notes = exactFilename is not null
            ? row["body"]?.GetValue<string>() ?? row["description"]?.GetValue<string>() ?? ""
            : row[github ? "body" : "description"]?.GetValue<string>() ?? "";
        var asset = assets?.FirstOrDefault(a => MatchesAsset(a?["name"]?.GetValue<string>(), exactFilename));
        var name = asset?["name"]?.GetValue<string>();
        var sha = ExtractChecksum(notes, name, exactFilename is null);
        var url = asset?[github ? "browser_download_url" : "url"]?.GetValue<string>();
        if (github)
        {
            var digest = asset?["digest"]?.GetValue<string>();
            if (!string.IsNullOrEmpty(digest) && sha is not null && !digest.Equals("sha256:" + sha, StringComparison.OrdinalIgnoreCase))
                sha = null;
            if (url is not null && !url.StartsWith(GitHubDownloadPrefix + tag + "/", StringComparison.Ordinal)) url = null;
        }
        return new(url, sha);
    }

    private static bool MatchesAsset(string? name, string? exactFilename) => exactFilename is not null
        ? name == exactFilename
        : name is not null && name.StartsWith("Nexus-Harness-Setup-", StringComparison.Ordinal) && name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);

    private static string? ExtractChecksum(string notes, string? assetName, bool legacy)
    {
        if (string.IsNullOrEmpty(assetName)) return null;
        var prefix = Regex.Escape(assetName) + ": SHA256 ";
        if (legacy) prefix = "(?:" + prefix + "|Windows installer SHA256: )";
        var sha = Regex.Match(notes, prefix + "([0-9a-fA-F]{64})").Groups[1].Value;
        return string.IsNullOrEmpty(sha) ? null : sha.ToLowerInvariant();
    }

    // The monitor on this computer holds the pairing tokens and answers 404 when no computer has the file.
    private static async Task<HttpResponseMessage> RequestPeerAsync(string file, string checksum, long offset, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:8769/peer-installer?file={file}&sha256={checksum.ToLowerInvariant()}");
        if (offset > 0) request.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(offset, null);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(10));
        try { return await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token); }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw new InvalidOperationException("The Nexus monitor is not answering.", ex); // not retried: the internet source is next
        }
    }

    /// <summary>A peer behind a slow line must not hold up an update that the internet would deliver sooner.</summary>
    internal static bool TooSlow(TimeSpan elapsed, DownloadMetrics? metrics) => elapsed > TimeSpan.FromSeconds(3) && metrics?.EtaSeconds > 20;

    // Another of the owner's computers may have this exact file. The published checksum decides, not the peer.
    private static async Task<bool> DownloadFromPeerAsync(string file, string checksum, bool onlyIfFast, Action<string, int?, DownloadMetrics?>? progress)
    {
        using var slow = new CancellationTokenSource();
        var receiving = new Stopwatch();
        void Watch(string stage, int? percent, DownloadMetrics? metrics)
        {
            progress?.Invoke(stage, percent, metrics);
            if (metrics is not null) receiving.Start();
            if (onlyIfFast && TooSlow(receiving.Elapsed, metrics)) slow.Cancel();
        }
        try
        {
            await DownloadVerifiedAsync((offset, ct) => RequestPeerAsync(Path.GetFileName(file), checksum, offset, ct), file, checksum, slow.Token, Watch);
            return true;
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or InvalidDataException or InvalidOperationException or OperationCanceledException) { return false; }
    }

    internal const string AlreadySaved = "the copy saved earlier";

    /// <summary>Gets the installer from the quickest source and says which. Every source continues the same partial file.</summary>
    internal static async Task<string> DownloadInstallerAsync(string tag, string source, string urlOrPath, string file, string checksum,
        string? token, Action<string, int?, DownloadMetrics?>? progress = null)
    {
        const string peer = "another of your computers";
        if (File.Exists(file) && string.Equals(await FileSha256Async(file), checksum, StringComparison.OrdinalIgnoreCase)) return AlreadySaved;
        if (await DownloadFromPeerAsync(file, checksum, onlyIfFast: true, progress)) return peer;
        try
        {
            await DownloadReleaseAsync(tag, source, urlOrPath, file, checksum, token, progress);
            return "the release page";
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or InvalidDataException or InvalidOperationException or OperationCanceledException)
        {
            if (!await DownloadFromPeerAsync(file, checksum, onlyIfFast: false, progress)) throw;
            return peer;
        }
    }

    private static async Task DownloadReleaseAsync(string tag, string source, string urlOrPath, string file, string checksum,
        string? token, Action<string, int?, DownloadMetrics?>? progress)
    {
        var gitlabPath = source == "gitlab" ? urlOrPath :
            $"/api/v4/projects/{ProjectPath}/packages/generic/nexus-harness/{tag.TrimStart('v')}/{Path.GetFileName(file)}";
        if (source == "gitlab" || !string.IsNullOrEmpty(token))
        {
            try
            {
                await DownloadVerifiedAsync((offset, ct) => RequestGitLabAsync(gitlabPath, token, TimeSpan.FromSeconds(15), ct, offset),
                    file, checksum, CancellationToken.None, progress);
                return;
            }
            catch (Exception ex) when (source == "github" && ex is HttpRequestException or IOException or InvalidDataException or InvalidOperationException or OperationCanceledException)
            {
                progress?.Invoke("GitLab unavailable; trying GitHub with saved bytes", null, null);
            }
        }
        await DownloadVerifiedAsync((offset, ct) => RequestGitHubAsync(new Uri(urlOrPath), TimeSpan.FromSeconds(15), ct, offset),
            file, checksum, CancellationToken.None, progress);
    }

    // A checksum-specific partial file survives cancellation, connection loss and source changes.
    // No incomplete file can be launched. Only a verified full file becomes the installer.
    internal static async Task DownloadVerifiedAsync(Func<long, CancellationToken, Task<HttpResponseMessage>> request,
        string file, string checksum, CancellationToken ct, Action<string, int?, DownloadMetrics?>? progress = null)
    {
        if (!Regex.IsMatch(checksum, "^[0-9a-fA-F]{64}$")) throw new InvalidDataException("Invalid published checksum.");
        var partial = file + "." + checksum.ToLowerInvariant() + ".partial";
        await using var gate = new FileStream(file + ".download.lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.DeleteOnClose);
        if (File.Exists(file) && await FileSha256Async(file) == checksum.ToLowerInvariant()) return;
        for (var attempt = 0; attempt < 3; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            var offset = File.Exists(partial) ? new FileInfo(partial).Length : 0;
            try
            {
                using var response = await request(offset, ct);
                if (offset > 0 && response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
                {
                    if (await VerifyPartialAsync(partial, file, checksum, ct, progress)) return;
                    continue;
                }
                await DownloadAsync(response, partial, offset, ct, progress);
                if (await VerifyPartialAsync(partial, file, checksum, ct, progress)) return;
                throw new InvalidDataException("The download did not match the published checksum and was discarded.");
            }
            catch (Exception ex) when (attempt < 2 && !ct.IsCancellationRequested &&
                (ex is HttpRequestException { StatusCode: null or HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests } ||
                 ex is HttpRequestException http && (int?)http.StatusCode >= 500 ||
                 ex is IOException || ex is OperationCanceledException))
            {
                progress?.Invoke("Connection interrupted; retrying from saved bytes", null, null);
                await Task.Delay(TimeSpan.FromSeconds(2), ct);
            }
        }
        throw new IOException("Download interrupted. Saved bytes are retained for the next attempt.");
    }

    private static async Task<bool> VerifyPartialAsync(string partial, string file, string checksum, CancellationToken ct,
        Action<string, int?, DownloadMetrics?>? progress)
    {
        progress?.Invoke("Verifying the installer checksum", null, null);
        if (!string.Equals(await FileSha256Async(partial), checksum, StringComparison.OrdinalIgnoreCase))
        {
            File.Delete(partial);
            return false;
        }
        ct.ThrowIfCancellationRequested();
        File.Move(partial, file, true);
        return true;
    }

    private static async Task DownloadAsync(HttpResponseMessage response, string file, long offset, CancellationToken ct,
        Action<string, int?, DownloadMetrics?>? progress)
    {
        response.EnsureSuccessStatusCode();
        var range = response.Content.Headers.ContentRange;
        var remaining = response.Content.Headers.ContentLength;
        if (response.StatusCode == HttpStatusCode.PartialContent)
        {
            if (range?.From != offset || range.To is not long end || range.Length is not long total ||
                end < offset || end != total - 1 || (remaining.HasValue && remaining != end - offset + 1))
                throw new InvalidDataException("Server returned an invalid download range; saved bytes retained.");
        }
        else if (response.StatusCode == HttpStatusCode.OK) offset = 0;
        else throw new InvalidDataException("Unexpected installer download response.");
        var size = response.StatusCode == HttpStatusCode.PartialContent ? range?.Length : remaining;
        await using var input = await response.Content.ReadAsStreamAsync(ct);
        await using var output = new FileStream(file, offset > 0 ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.Read);
        var buffer = new byte[128 * 1024];
        long received = offset;
        var totalWatch = Stopwatch.StartNew();
        var refresh = Stopwatch.StartNew();
        void Report()
        {
            var elapsed = totalWatch.Elapsed.TotalSeconds;
            double? speed = elapsed >= 0.25 && received > offset ? (received - offset) / elapsed : null;
            int? eta = speed > 0 && size > 0 && size >= received ? (int)Math.Min(int.MaxValue, Math.Ceiling((size.Value - received) / speed.Value)) : null;
            int? pct = size > 0 ? (int)Math.Min(100, received * 100 / size.Value) : null;
            progress?.Invoke(offset > 0 ? "Resuming installer download" : "Downloading the installer", pct, new(received, size, speed, eta));
        }
        Report();
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(ct);
        while (true)
        {
            idle.CancelAfter(TimeSpan.FromSeconds(60));
            var count = await input.ReadAsync(buffer, idle.Token);
            idle.CancelAfter(Timeout.InfiniteTimeSpan);
            if (count == 0) break;
            await output.WriteAsync(buffer.AsMemory(0, count), ct);
            received += count;
            if (size.HasValue && received > size) throw new InvalidDataException("Server exceeded the declared installer size.");
            if (refresh.ElapsedMilliseconds < 300) continue;
            Report();
            refresh.Restart();
        }
        if (size.HasValue && received != size) throw new IOException("Installer download ended early.");
        Report();
    }

    internal static async Task<string> FileSha256Async(string path)
    {
        await using var stream = File.OpenRead(path);
        return Convert.ToHexString(await SHA256.HashDataAsync(stream)).ToLowerInvariant();
    }

    internal static async Task<string?> BackupSecretsAsync(string root, string folder, string version, string? nodePath = null)
    {
        var secrets = Path.Combine(root, "secrets");
        if (!Directory.Exists(secrets)) return null;
        var backup = Path.Combine(folder, "backups", $"{DateTime.Now:yyyyMMdd-HHmmss}-{version}-{Guid.NewGuid():N}");
        var partial = backup + ".partial";
        Directory.CreateDirectory(partial);
        try
        {
            foreach (var file in Directory.GetFiles(secrets))
            {
                var name = Path.GetFileName(file);
                // SQLite owns these temporary files. The online backup includes committed WAL data.
                if (Regex.IsMatch(name, @"\.(sqlite|sqlite3|db)-(wal|shm|journal)$", RegexOptions.IgnoreCase)) continue;
                var destination = Path.Combine(partial, name);
                if (Regex.IsMatch(name, @"\.(sqlite|sqlite3|db)$", RegexOptions.IgnoreCase))
                    await BackupDatabaseAsync(nodePath ?? Path.Combine(root, "runtime", "node.exe"), file, destination);
                else File.Copy(file, destination);
            }
            Directory.Move(partial, backup);
            return backup;
        }
        finally { if (Directory.Exists(partial)) Directory.Delete(partial, true); }
    }

    private static async Task BackupDatabaseAsync(string node, string source, string destination)
    {
        const string script = """
            import { DatabaseSync, backup } from 'node:sqlite';
            const [source, destination] = process.argv.slice(1);
            const db = new DatabaseSync(source, { readOnly: true });
            try { await backup(db, destination); } finally { db.close(); }
            const copy = new DatabaseSync(destination);
            try {
                if (copy.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete' ||
                    copy.prepare('PRAGMA quick_check').all().some(row => row.quick_check !== 'ok'))
                    throw new Error('SQLite backup verification failed');
            } finally { copy.close(); }
            """;
        var start = new ProcessStartInfo(node) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true };
        foreach (var arg in new[] { "--input-type=module", "-e", script, source, destination }) start.ArgumentList.Add(arg);
        using var process = Process.Start(start) ?? throw new IOException("Could not start SQLite backup.");
        var error = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        if (process.ExitCode != 0) throw new IOException($"SQLite backup failed for {Path.GetFileName(source)}: {await error}");
        await error;
    }

}
