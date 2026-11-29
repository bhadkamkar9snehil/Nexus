using System.Text.Json.Nodes;

namespace Nexus.Installation;

internal sealed class UpdateRecovery(string root, string logs, bool disabled, Action<string> log)
{
    private string? snapshot;
    private string? previousVersion;
    private string status = disabled ? "disabled" : "snapshot-unavailable";
    private string? error;
    private string Store => Path.Combine(logs, "installer-recovery");
    internal JsonObject Receipt => new()
    {
        ["status"] = status, ["snapshot"] = snapshot ?? "", ["previousVersion"] = previousVersion ?? "", ["error"] = error ?? ""
    };

    internal async Task CaptureAsync()
    {
        if (disabled) { log("Installer rollback explicitly disabled."); return; }
        var installed = UpdateState.SelectInstallation(root);
        if (!installed.Matches(root) || installed.Version is null || installed.Hive is null)
            throw new InvalidOperationException("Cannot verify the previous installation.");
        previousVersion = installed.Version;
        if (!await new MonitorInstallation(root, logs).WaitHealthyAsync(TimeSpan.FromSeconds(20)))
            throw new InvalidOperationException("Repair the existing monitor before updating.");
        snapshot = RecoverySnapshot.Capture(root, previousVersion, Store, installed.Hive);
        status = "snapshot-ready";
        log($"Verified previous installation at {snapshot}");
    }

    internal async Task CompleteAsync(bool success)
    {
        if (snapshot is null) return;
        if (success)
        {
            status = "previous-version-saved";
            try { RecoverySnapshot.Prune(Store); }
            catch (Exception ex) { log($"Recovery retention cleanup failed: {ex.Message}"); }
            return;
        }
        (status, error) = await RestoreSnapshotAsync(snapshot, root, IsPreviousHealthyAsync, RestoreAsync);
        log(error is null ? $"Recovery: {status}" : $"Recovery failed: {error}. Snapshot retained at {snapshot}");
    }

    internal static async Task<(string Status, string? Error)> RestoreSnapshotAsync(string snapshot, string root,
        Func<RecoverySnapshot, Task<bool>> previousHealthy, Func<RecoverySnapshot, Task> restore)
    {
        try
        {
            var receipt = RecoverySnapshot.Load(snapshot, root);
            if (await previousHealthy(receipt)) return ("previous-version-running", null);
            await restore(receipt);
            return ("restored-and-verified", null);
        }
        catch (Exception ex)
        {
            try { RecoverySnapshot.Protect(snapshot); }
            catch (Exception protect) { return ("restore-failed", $"{ex.Message}; could not protect snapshot: {protect.Message}"); }
            return ("restore-failed", ex.Message);
        }
    }

    private async Task<bool> IsPreviousHealthyAsync(RecoverySnapshot receipt) => VersionMatches() &&
        await new MonitorInstallation(root, logs).WaitHealthyAsync(TimeSpan.FromSeconds(5)) && receipt.MatchesPayload(root);

    private async Task RestoreAsync(RecoverySnapshot receipt)
    {
        var monitor = new MonitorInstallation(root, logs);
        var registration = UpdateState.SelectInstallation(root);
        if (registration.Matches(root) && registration.Hive != receipt.RegistryHive)
            throw new UnauthorizedAccessException("The installation registry hive changed. Recovery requires explicit repair.");
        receipt.CheckRegistryWritable();
        await monitor.TakeOverAsync(stopClients: true, sameRootOnly: true);
        receipt.RestoreFiles(snapshot!);
        receipt.RestoreRegistry();
        var start = new System.Diagnostics.ProcessStartInfo(Path.Combine(root, "Nexus.Setup.exe"))
            { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root };
        foreach (var arg in new[] { "repair", root }) start.ArgumentList.Add(arg);
        using var child = System.Diagnostics.Process.Start(start) ?? throw new IOException("Recovery setup could not start.");
        await child.WaitForExitAsync().WaitAsync(TimeSpan.FromMinutes(5));
        if (child.ExitCode != 0 || !VersionMatches() || !await monitor.WaitHealthyAsync(TimeSpan.FromSeconds(20)))
            throw new InvalidOperationException("Restored Nexus version or monitor could not be verified.");
    }

    private bool VersionMatches() =>
        UpdateState.SelectInstallation(root) is var installed && installed.Matches(root) &&
        installed.Version == previousVersion && File.Exists(Path.Combine(root, "VERSION")) && File.ReadAllText(Path.Combine(root, "VERSION")).Trim() == previousVersion;
}
