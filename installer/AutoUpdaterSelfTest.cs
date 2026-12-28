using System.Text.Json.Nodes;

namespace Nexus.Installation;

internal static class AutoUpdaterSelfTest
{
    internal static void Run()
    {
        TestReleaseSelection();
        TestDecisionsAsync().GetAwaiter().GetResult();
        TestInstallVerificationAsync().GetAwaiter().GetResult();
        TestReceipt();
        TestDownloadAsync().GetAwaiter().GetResult();
        TestQuickConnectAsync().GetAwaiter().GetResult();
        TestStaleDownloads();
        TestSecretsBackupAsync().GetAwaiter().GetResult();
        Console.WriteLine("Native update decision and receipt tests passed.");
    }

    private static async Task TestQuickConnectAsync()
    {
        System.Net.IPAddress dead = new([10, 0, 0, 1]), refused = new([10, 0, 0, 2]), good = new([10, 0, 0, 3]);
        var cancelled = new TaskCompletionSource();
        async Task<MemoryStream> Open(System.Net.IPAddress address, int port, CancellationToken ct)
        {
            if (address.Equals(refused)) throw new System.Net.Sockets.SocketException(10061);
            if (address.Equals(good)) return new MemoryStream([3]);
            try { await Task.Delay(Timeout.Infinite, ct); } finally { cancelled.TrySetResult(); }
            return new MemoryStream();
        }
        var clock = System.Diagnostics.Stopwatch.StartNew();
        using var stream = await QuickConnect.FirstAsync([dead, refused, good], 443, Open, CancellationToken.None);
        Require(stream.ReadByte() == 3 && clock.Elapsed < TimeSpan.FromSeconds(5), "a dead or refusing address does not hold up the next");
        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(5)); // the dead one is given up, not left running
        try { await QuickConnect.FirstAsync([refused], 443, Open, CancellationToken.None); Require(false, "no address answered"); }
        catch (System.Net.Sockets.SocketException) { }
        using var limit = new CancellationTokenSource(100);
        try { await QuickConnect.FirstAsync([dead], 443, Open, limit.Token); Require(false, "a cancelled connection stops"); }
        catch (OperationCanceledException) { }
    }

    private static void TestStaleDownloads()
    {
        var dir = Directory.CreateTempSubdirectory("nexus-stale-download-test-");
        try
        {
            var current = Path.Combine(dir.FullName, "Nexus-Harness-Setup-2.exe");
            var old = Path.Combine(dir.FullName, "Nexus-Harness-Setup-1.exe");
            var orphan = old + ".download.lock";
            var resumed = current + ".abc.partial";
            var unrelated = Path.Combine(dir.FullName, "notes.partial");
            var cutoff = DateTime.UtcNow.AddDays(-7);
            foreach (var file in new[] { orphan, resumed, unrelated })
            {
                File.WriteAllText(file, "");
                File.SetLastWriteTimeUtc(file, cutoff.AddDays(-1));
            }
            AutoUpdater.PruneStaleDownloads(dir.FullName, current, cutoff);
            Require(!File.Exists(orphan) && File.Exists(resumed) && File.Exists(unrelated), "stale cleanup preserves current and unrelated files");
        }
        finally { dir.Delete(recursive: true); }
    }

    private static async Task TestSecretsBackupAsync()
    {
        var root = Path.Combine(Path.GetTempPath(), "nexus-backup-test-" + Guid.NewGuid().ToString("N"));
        var secrets = Path.Combine(root, "secrets");
        var logs = Path.Combine(root, "logs");
        Directory.CreateDirectory(secrets);
        var file = Path.Combine(secrets, "peer-messages.sqlite");
        const string fixture = """
            import { DatabaseSync } from 'node:sqlite';
            const db = new DatabaseSync(process.argv[1]);
            db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE messages(value TEXT); INSERT INTO messages VALUES ('committed');");
            console.log('ready');
            process.stdin.resume();
            process.stdin.on('end', () => db.close());
            """;
        var start = new System.Diagnostics.ProcessStartInfo("node.exe")
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true };
        foreach (var arg in new[] { "--input-type=module", "-e", fixture, file }) start.ArgumentList.Add(arg);
        try
        {
            using var writer = System.Diagnostics.Process.Start(start)!;
            try
            {
                Require(await writer.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(20)) == "ready", "WAL fixture started");
                Require(File.Exists(file + "-wal") && File.Exists(file + "-shm"), "live SQLite sidecars present");
                File.WriteAllText(Path.Combine(secrets, "orphan.sqlite-shm"), "temporary");
                File.WriteAllText(Path.Combine(secrets, "settings.json"), "{}");
                var snapshot = (await UpdateState.BackupSecretsAsync(root, logs, "1.0.0", "node.exe"))!;
                Require(File.Exists(Path.Combine(snapshot, "settings.json")), "settings backed up");
                Require(Directory.GetFiles(snapshot).Length == 2, "SQLite sidecars excluded");
                const string verify = """
                    import { DatabaseSync } from 'node:sqlite';
                    const db = new DatabaseSync(process.argv[1], {readOnly:true});
                    try { if (db.prepare('SELECT value FROM messages').get().value !== 'committed') process.exitCode=1; }
                    finally { db.close(); }
                    """;
                var check = new System.Diagnostics.ProcessStartInfo("node.exe") { UseShellExecute = false, CreateNoWindow = true };
                foreach (var arg in new[] { "--input-type=module", "-e", verify, Path.Combine(snapshot, "peer-messages.sqlite") }) check.ArgumentList.Add(arg);
                using var reader = System.Diagnostics.Process.Start(check)!;
                await reader.WaitForExitAsync();
                Require(reader.ExitCode == 0, "committed WAL data retained");
                File.WriteAllText(Path.Combine(secrets, "invalid.sqlite"), "not a database");
                try { await UpdateState.BackupSecretsAsync(root, logs, "1.0.0", "node.exe"); throw new Exception("Invalid SQLite backup accepted"); }
                catch (IOException) { Require(Directory.GetDirectories(Path.Combine(logs, "backups")).Length == 1, "failed backup is not published"); }
            }
            finally { writer.StandardInput.Close(); await writer.WaitForExitAsync(); }
        }
        finally { Directory.Delete(root, true); }
        Console.WriteLine("Live SQLite update backup tests passed.");
    }


    private static async Task TestDownloadAsync()
    {
        var folder = Path.Combine(Path.GetTempPath(), "nexus-download-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var file = Path.Combine(folder, "setup.exe");
            byte[] bytes = [1, 2, 3, 4, 5, 6];
            var sha = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
            var partial = file + "." + sha + ".partial";
            using var cancel = new CancellationTokenSource();
            var attempts = 0;
            HttpResponseMessage Reply(byte[] data, System.Net.HttpStatusCode code = System.Net.HttpStatusCode.OK)
                => new(code) { Content = new ByteArrayContent(data) };
            await File.WriteAllBytesAsync(partial, bytes[..3]);
            await UpdateState.DownloadVerifiedAsync((offset, _) =>
            {
                Require(offset == 3, "resume starts at saved bytes");
                attempts++;
                var response = Reply(bytes[3..], System.Net.HttpStatusCode.PartialContent);
                response.Content.Headers.ContentRange = new System.Net.Http.Headers.ContentRangeHeaderValue(3, 5, 6);
                return Task.FromResult(response);
            }, file, sha, CancellationToken.None);
            Require(attempts == 1 && File.ReadAllBytes(file).SequenceEqual(bytes) && !File.Exists(partial), "resume verifies full bytes");
            await UpdateState.DownloadVerifiedAsync((_, _) => throw new Exception("verified installer must be reused"), file, sha, CancellationToken.None);
            Require(!File.Exists(file + ".download.lock"), "download lock is removed after verified reuse");
            File.Delete(file);
            await File.WriteAllBytesAsync(partial, bytes[..3]);
            await UpdateState.DownloadVerifiedAsync((offset, _) =>
            {
                Require(offset == 3, "range requested before full response");
                return Task.FromResult(Reply(bytes));
            }, file, sha, CancellationToken.None);
            Require(File.ReadAllBytes(file).SequenceEqual(bytes), "server ignoring Range restarts safely");
            File.Delete(file);
            await File.WriteAllBytesAsync(partial, bytes);
            await UpdateState.DownloadVerifiedAsync((offset, _) => Task.FromResult(Reply([], System.Net.HttpStatusCode.RequestedRangeNotSatisfiable)), file, sha, CancellationToken.None);
            Require(File.ReadAllBytes(file).SequenceEqual(bytes), "already complete partial is verified");
            UpdateState.DownloadMetrics Remaining(int seconds) => new(1, 2, 1, seconds);
            Require(UpdateState.TooSlow(TimeSpan.FromSeconds(4), Remaining(60)) && !UpdateState.TooSlow(TimeSpan.FromSeconds(4), Remaining(10)) &&
                !UpdateState.TooSlow(TimeSpan.FromSeconds(1), Remaining(60)), "only a slow peer is left for the internet source");
            File.Delete(file);
            await File.WriteAllBytesAsync(partial, bytes[..3]);
            try
            {
                await UpdateState.DownloadVerifiedAsync((offset, _) =>
                {
                    var response = Reply(bytes[3..], System.Net.HttpStatusCode.PartialContent);
                    response.Content.Headers.ContentRange = new System.Net.Http.Headers.ContentRangeHeaderValue(2, 4, 6);
                    return Task.FromResult(response);
                }, file, sha, CancellationToken.None);
                throw new Exception("invalid range accepted");
            }
            catch (InvalidDataException) { Require(new FileInfo(partial).Length == 3 && !File.Exists(file), "invalid range preserves saved bytes"); }
            try
            {
                await UpdateState.DownloadVerifiedAsync((_, _) => Task.FromResult(Reply([9,9,9])), file, sha, CancellationToken.None);
                throw new Exception("invalid checksum accepted");
            }
            catch (InvalidDataException) { Require(!File.Exists(partial) && !File.Exists(file), "invalid checksum never becomes installer"); }
            attempts = 0;
            await UpdateState.DownloadVerifiedAsync((offset, _) =>
            {
                attempts++;
                if (attempts == 1)
                {
                    var response = Reply(bytes[..3]);
                    response.Content.Headers.ContentLength = 6;
                    return Task.FromResult(response);
                }
                Require(offset == 3, "retry retains interrupted response");
                var resumed = Reply(bytes[3..], System.Net.HttpStatusCode.PartialContent);
                resumed.Content.Headers.ContentRange = new System.Net.Http.Headers.ContentRangeHeaderValue(3, 5, 6);
                return Task.FromResult(resumed);
            }, file, sha, CancellationToken.None);
            Require(attempts == 2 && File.ReadAllBytes(file).SequenceEqual(bytes), "automatic retry resumes interrupted download");
            Console.WriteLine("Native resumable download tests passed.");
        }
        finally { Directory.Delete(folder, true); }
    }

    private static JsonObject Release(string tag, bool github = false, string? digest = null, string? url = null)
    {
        var name = $"Nexus-Harness-Setup-{tag.TrimStart('v')}-windows-x64.exe";
        var sha = new string('a', 64);
        var asset = new JsonObject { ["name"] = name };
        asset[github ? "browser_download_url" : "url"] = url ?? (github
            ? UpdateState.GitHubDownloadPrefix + tag + "/" + name
            : UpdateState.GitLab + "/api/v4/projects/55/packages/generic/nexus-harness/" + tag.TrimStart('v') + "/" + name);
        if (github) asset["digest"] = digest ?? "sha256:" + sha;
        return new JsonObject
        {
            ["tag_name"] = tag, [github ? "body" : "description"] = name + ": SHA256 " + sha,
            ["assets"] = github ? new JsonArray(asset) : new JsonObject { ["links"] = new JsonArray(asset) }
        };
    }

    private static void TestReleaseSelection()
    {
        var latest = AutoUpdater.SelectLatestRelease([Release("v1.18.0", true), Release("v1.19.0"), Release("v1.17.0")]);
        Require(latest?.Tag == "v1.19.0", "latest release across sources");
        Require(AutoUpdater.SelectLatestRelease([Release("v1.18.0", true)])?.Source == "github", "public release without token");
        Require(AutoUpdater.SelectLatestRelease([Release("v1.18.0", true, "sha256:" + new string('b', 64))]) is null, "digest disagreement");
        Require(AutoUpdater.SelectLatestRelease([Release("v1.18.0", false, url: "https://example.com/setup.exe")]) is null, "untrusted GitLab host");
        Require(AutoUpdater.SelectLatestRelease([Release("v1.18.0", true, url: UpdateState.GitHubDownloadPrefix + "v1.18.0/other.exe")]) is null, "wrong GitHub filename");
        var noChecksum = Release("v1.19.0");
        noChecksum["description"] = "no checksum";
        Require(AutoUpdater.SelectLatestRelease([noChecksum]) is null, "missing checksum");
        Require(AutoUpdater.IdleWaitReason(false, 20) is not null && AutoUpdater.IdleWaitReason(false, 900) is null, "unattended idle policy");
        Require(AutoUpdater.IdleWaitReason(true, 900) is not null && AutoUpdater.IdleWaitReason(true, 20) is null, "interactive approval policy");
    }

    private static async Task TestDecisionsAsync()
    {
        var folder = Path.Combine(Path.GetTempPath(), "nexus-update-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var releases = Path.Combine(folder, "releases.json");
        var runs = Path.Combine(folder, "runs.json");
        try
        {
            File.WriteAllText(releases, new JsonArray(Release("v1.18.0")).ToJsonString());
            File.WriteAllText(runs, "[]");
            var idle = AutoUpdater.UacWillAsk() ? "20" : "900";
            Require((await DecideAsync(folder, releases, runs, "1.18.0", idle))["reason"]!.ToString().Contains("already on"), "current version");
            Require(!(await DecideAsync(folder, releases, runs, "1.18.0-dev3", idle))["reason"]!.ToString().Contains("already on"), "release after its test build");
            var active = new JsonObject { ["status"] = "running", ["started"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
            File.WriteAllText(runs, new JsonArray(active).ToJsonString());
            Require((await DecideAsync(folder, releases, runs, "1.17.0", idle))["reason"]!.ToString().Contains("tool call is running"), "running tool defers update");
            File.WriteAllText(runs, "[]");
            var eligible = await DecideAsync(folder, releases, runs, "1.17.0", idle);
            Require(eligible["action"]!.ToString() == "install" || eligible["reason"]!.ToString().Contains("installer is already running"), "eligible release decision");
            UpdateState.SaveAutoUpdate(folder, false);
            Require((await DecideAsync(folder, releases, runs, "1.17.0", idle))["reason"]!.ToString().Contains("switched off"), "disabled updates");
        }
        finally { Directory.Delete(folder, true); }
    }

    private static async Task<JsonNode> DecideAsync(string folder, string releases, string runs, string installed, string idle)
    {
        using var text = new StringWriter();
        var output = Console.Out;
        Console.SetOut(text);
        try
        {
            var code = await AutoUpdater.RunAsync(["--dry-run", "--root", folder, "--releases-json", releases, "--runs-json", runs,
                "--installed-version", installed, "--idle-seconds", idle], folder);
            Require(code == 0, "dry-run exit code");
            return JsonNode.Parse(text.ToString())!;
        }
        finally { Console.SetOut(output); }
    }

    private static async Task TestInstallVerificationAsync()
    {
        var root = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "Nexus fixture"));
        var current = new UpdateState.Installation("1.18.0", root);
        Require(await AutoUpdater.VerifyInstallAsync(current, root, "1.18.0", () => Task.FromResult(true)) is null, "successful install verified");
        Require(await AutoUpdater.VerifyInstallAsync(current, root, "1.18.0", () => Task.FromResult(false)) is not null, "missing or unhealthy monitor rejected");
        Require(await AutoUpdater.VerifyInstallAsync(current, root, "1.19.0", () => throw new Exception("stale version")) is not null, "stale registration rejected");
        Require(await AutoUpdater.VerifyInstallAsync(current, Path.Combine(root, "wrong"), "1.18.0", () => throw new Exception("wrong root")) is not null, "wrong installation root rejected");
    }

    private static void TestReceipt()
    {
        var folder = Path.Combine(Path.GetTempPath(), "nexus-receipt-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var recovery = new JsonObject { ["status"] = "restored-and-verified" };
            Require(AutoUpdater.SaveReceipt(folder, Path.Combine(folder, "update.log"), "v1.18.0", 5, false, "fixture.log", 5, recovery),
                "failed installation receipt persisted");
            var receipt = JsonNode.Parse(File.ReadAllText(Path.Combine(folder, "last-install-receipt.json")))!;
            Require(receipt["exitCode"]!.GetValue<int>() == 5 && receipt["installerExitCode"]!.GetValue<int>() == 5,
                "original failure code preserved");
            Require(receipt["monitorVerified"]!.GetValue<bool>() == false, "rollback not reported as target success");
            Require(receipt["recovery"]!["status"]!.ToString() == "restored-and-verified", "recovery result persisted");
        }
        finally { Directory.Delete(folder, true); }
    }

    private static void Require(bool condition, string message)
    {
        if (!condition) throw new Exception("Native updater regression: " + message);
    }
}
