using System.Text.Json.Nodes;

namespace Nexus.Installation;

internal static class RecoverySelfTest
{
    internal static void Run()
    {
        var parent = Path.Combine(Path.GetTempPath(), "nexus-recovery-test-" + Guid.NewGuid().ToString("N"));
        var root = Path.Combine(parent, "installed Nexus");
        var store = Path.Combine(parent, "snapshots");
        try
        {
            Seed(root);
            var snapshot = RecoverySnapshot.Capture(root, "1.18.4", store, null);
            var receipt = RecoverySnapshot.Load(snapshot, root);
            Require(receipt.MatchesPayload(root), "snapshot matches installed payload");
            Require(!Directory.Exists(Path.Combine(snapshot, "payload", "secrets")), "no secrets in snapshot");
            Require(!File.Exists(Path.Combine(snapshot, "payload", "monitor.log")), "no live logs in snapshot");
            Require(!Directory.Exists(Path.Combine(snapshot, "payload", ".sessions")), "no session state in snapshot");
            File.WriteAllText(Path.Combine(root, "VERSION"), "1.18.5");
            File.WriteAllText(Path.Combine(root, "Nexus.Setup.exe"), "failed installer");
            File.WriteAllText(Path.Combine(root, "secrets", "key.txt"), "updated private fixture");
            File.WriteAllText(Path.Combine(root, "unrelated.txt"), "new user data");
            Reject(() => RecoverySnapshot.Load(snapshot, Path.Combine(parent, "wrong root")));
            Require(!receipt.MatchesPayload(root), "partial update detected");
            var result = UpdateRecovery.RestoreSnapshotAsync(snapshot, root, _ => Task.FromResult(false), saved =>
            {
                saved.RestoreFiles(snapshot);
                return Task.CompletedTask;
            }).GetAwaiter().GetResult();
            Require(result.Status == "restored-and-verified", "failed update restores previous payload");
            Require(receipt.MatchesPayload(root), "restored file checksums verified");
            Require(File.ReadAllText(Path.Combine(root, "secrets", "key.txt")) == "updated private fixture", "private data preserved");
            Require(File.ReadAllText(Path.Combine(root, "unrelated.txt")) == "new user data", "unrelated file preserved");

            TestReuse(snapshot, root, store);
            TestRecoveryOutcome(snapshot, root);
            TestCorruption(snapshot, root);
            TestRetention(store, snapshot);
            Reject(() => RecoverySnapshot.Capture(root, "1.18.4", Path.Combine(root, "nested"), null));
            File.Delete(Path.Combine(root, "Nexus.Setup.exe"));
            Reject(() => RecoverySnapshot.Capture(root, "1.18.4", store, null));
            Require(!Directory.EnumerateDirectories(store, "*.partial").Any(), "failed capture did not publish partial snapshot");
        }
        finally { Directory.Delete(parent, true); }
        Console.WriteLine("Native recovery snapshot tests passed.");
    }

    private static void Seed(string root)
    {
        foreach (var name in new[] { "Nexus.Setup.exe", "Nexus.UpdateHelper.exe", "Nexus.Desktop.exe", "VERSION",
            @"runtime\node.exe", @"secrets\key.txt", @".sessions\state.json", "monitor.log", "payload.mjs" })
        {
            var file = Path.Combine(root, name);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(file, name == "VERSION" ? "1.18.4" : "fixture " + name);
        }
    }

    private static void TestReuse(string snapshot, string root, string store)
    {
        // The older snapshot is damaged: the next one must hold the installed file, and both stay independent of the installation.
        var old = Path.Combine(snapshot, "payload", "payload.mjs");
        var original = File.ReadAllText(old);
        File.WriteAllText(old, new string('x', original.Length));
        var next = RecoverySnapshot.Capture(root, "1.18.4", store, null);
        Require(RecoverySnapshot.Load(next, root).MatchesPayload(root), "damaged snapshot file is not reused");
        File.WriteAllText(old, original);
        Directory.Delete(next, true);
        TestLinkWithoutReading(root, store);
        next = RecoverySnapshot.Capture(root, "1.18.4", store, null);
        File.WriteAllText(Path.Combine(root, "payload.mjs"), "changed by an update");
        RecoverySnapshot.Load(next, root);
        RecoverySnapshot.Load(snapshot, root);
        Directory.Delete(next, true);
        RecoverySnapshot.Load(snapshot, root).RestoreFiles(snapshot);
        Require(File.ReadAllText(Path.Combine(root, "payload.mjs")) == original, "reused snapshot restores the installed file");
    }

    private static void TestLinkWithoutReading(string root, string store)
    {
        var installed = Path.Combine(root, "payload.mjs");
        var original = File.ReadAllText(installed);
        var time = File.GetLastWriteTimeUtc(installed);
        var first = RecoverySnapshot.Capture(root, "1.18.4", store, null);
        string second;
        // A file that nobody else may open proves that an unchanged file is not read.
        using (new FileStream(installed, FileMode.Open, FileAccess.Read, FileShare.None))
            second = RecoverySnapshot.Capture(root, "1.18.4", store, null);
        RecoverySnapshot.Load(second, root);

        // Same size and time, but the installed version lists another hash: the file is copied.
        var changed = new string('y', original.Length);
        File.WriteAllText(installed, changed);
        File.SetLastWriteTimeUtc(installed, time);
        var list = Path.Combine(root, PayloadManifest.FileName);
        File.WriteAllText(list, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(installed))) + "  payload.mjs");
        var third = RecoverySnapshot.Capture(root, "1.18.4", store, null);
        Require(File.ReadAllText(Path.Combine(third, "payload", "payload.mjs")) == changed, "changed file with an old time is copied");

        File.Delete(list);
        File.WriteAllText(installed, original);
        File.SetLastWriteTimeUtc(installed, time);
        // Damage that keeps size and time is refused when the snapshot is loaded for a restore.
        var saved = Path.Combine(second, "payload", "payload.mjs");
        var savedTime = File.GetLastWriteTimeUtc(saved);
        File.WriteAllText(saved, new string('x', original.Length));
        File.SetLastWriteTimeUtc(saved, savedTime);
        Reject(() => RecoverySnapshot.Load(second, root));
        foreach (var folder in new[] { first, second, third }) Directory.Delete(folder, true);
    }

    private static void TestRecoveryOutcome(string snapshot, string root)
    {
        var result = UpdateRecovery.RestoreSnapshotAsync(snapshot, root, _ => Task.FromResult(true),
            _ => throw new Exception("Healthy installation must not be stopped")).GetAwaiter().GetResult();
        Require(result.Status == "previous-version-running", "no restore if previous installation remains healthy");
        result = UpdateRecovery.RestoreSnapshotAsync(snapshot, root, _ => Task.FromResult(false),
            _ => throw new UnauthorizedAccessException("fixture registry permission denied")).GetAwaiter().GetResult();
        Require(result.Status == "restore-failed" && result.Error!.Contains("permission denied"), "failed recovery is reported");
        Require(File.Exists(Path.Combine(snapshot, ".keep")), "failed recovery snapshot is protected");
        File.Delete(Path.Combine(snapshot, ".keep"));
    }

    private static void TestCorruption(string snapshot, string root)
    {
        var file = Path.Combine(snapshot, "payload", "payload.mjs");
        var original = File.ReadAllText(file);
        File.WriteAllText(file, "corrupt snapshot");
        Reject(() => RecoverySnapshot.Load(snapshot, root));
        File.WriteAllText(file, original);
        var manifest = Path.Combine(snapshot, "manifest.json");
        var json = File.ReadAllText(manifest);
        var changed = JsonNode.Parse(json)!;
        changed["Hashes"]![@"..\outside.txt"] = "invalid";
        File.WriteAllText(manifest, changed.ToJsonString());
        Reject(() => RecoverySnapshot.Load(snapshot, root));
        changed = JsonNode.Parse(json)!;
        changed["Hashes"]![@"secrets\key.txt"] = "invalid";
        File.WriteAllText(manifest, changed.ToJsonString());
        Reject(() => RecoverySnapshot.Load(snapshot, root));
        File.WriteAllText(manifest, json);
        Require(File.ReadAllText(Path.Combine(root, "VERSION")) == "1.18.4", "corruption refusal left installation unchanged");
    }

    private static void TestRetention(string store, string snapshot)
    {
        var fixtures = Enumerable.Range(1, 3).Select(i => Path.Combine(store,
            $"snapshot-1.18.3-20261120T0{i}0000-{Guid.NewGuid():N}")).ToArray();
        foreach (var folder in fixtures)
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "manifest.json"), "{}");
        }
        RecoverySnapshot.Protect(fixtures[0]);
        Directory.CreateDirectory(Path.Combine(store, "user-notes"));
        for (var i = 0; i < fixtures.Length; i++) Directory.SetCreationTimeUtc(fixtures[i], DateTime.UtcNow.AddDays(i - 4));
        RecoverySnapshot.Prune(store);
        Require(Directory.Exists(snapshot) && Directory.Exists(fixtures[0]) && Directory.Exists(fixtures[2]), "retain current and protected snapshots");
        Require(!Directory.Exists(fixtures[1]), "prune oldest unprotected snapshot");
        Require(Directory.Exists(Path.Combine(store, "user-notes")), "retain unrelated directories");
    }

    private static void Require(bool condition, string message)
    {
        if (!condition) throw new Exception("Recovery regression: " + message);
    }

    private static void Reject(Action action)
    {
        try { action(); }
        catch (Exception error) when (error is InvalidDataException or IOException or InvalidOperationException) { return; }
        throw new Exception("Unsafe recovery operation was accepted.");
    }
}
