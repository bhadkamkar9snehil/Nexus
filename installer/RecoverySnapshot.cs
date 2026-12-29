using System.Collections.Concurrent;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Nexus.Installation;

// Snapshot the installed payload, not mutable runtime data. No extra service or elevation.
internal sealed record RecoverySnapshot(string Root, string Version, DateTimeOffset CapturedAtUtc,
    Dictionary<string, string> Hashes, string? RegistryHive, Dictionary<string, RecoverySnapshot.RegistryValue>? RegistryValues)
{
    internal sealed record RegistryValue(RegistryValueKind Kind, JsonElement Value);
    private static readonly string[] Required = ["Nexus.Setup.exe", "Nexus.UpdateHelper.exe", "Nexus.Desktop.exe", "VERSION", @"runtime\node.exe"];
    private static readonly HashSet<string> PrivateDirectories = new(StringComparer.OrdinalIgnoreCase)
        { "secrets", ".git", ".sessions", "ChromeProfile", "EdgeProfile", ".playwright" };
    private static readonly HashSet<string> PrivateExtensions = new(StringComparer.OrdinalIgnoreCase)
        { ".log", ".jsonl", ".sqlite", ".sqlite3", ".db", ".wal", ".shm" };
    private static readonly EnumerationOptions Entries = new() { AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false };
    private static string Hash(string path) { using var file = File.OpenRead(path); return Convert.ToHexString(SHA256.HashData(file)); }

    internal static string Capture(string root, string version, string store, string? hive)
    {
        root = SetupPath.Normalize(root);
        store = SetupPath.Normalize(store);
        if (store.Equals(root, StringComparison.OrdinalIgnoreCase) || store.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Recovery storage must be outside the installation.");
        if (!Regex.IsMatch(version, @"^\d+\.\d+\.\d+$") || File.ReadAllText(Path.Combine(root, "VERSION")).Trim() != version)
            throw new InvalidDataException("The registered and installed Nexus versions do not match.");
        var snapshot = Path.Combine(store, $"snapshot-{version}-{DateTime.UtcNow:yyyyMMddTHHmmss}-{Guid.NewGuid():N}");
        var partial = snapshot + ".partial";
        Resolve(root, "VERSION"); // Refuses an installation behind a directory link; the scan below skips links.
        var files = PayloadFiles(new DirectoryInfo(root)).ToArray();
        if (new DriveInfo(Path.GetPathRoot(store)!).AvailableFreeSpace < files.Sum(f => f.Length) + 128L * 1024 * 1024)
            throw new IOException("Not enough free space for the previous Nexus installation.");
        try
        {
            var previous = Latest(store, root);
            var installed = InstalledHashes(root);
            var copied = new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            Each(files, file =>
            {
                var relative = Path.GetRelativePath(root, file.FullName);
                var destination = Path.Combine(partial, "payload", relative);
                Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                copied[relative] = previous is { } last && Reuse(last, installed, relative, file, destination)
                    ? last.Hashes[relative] : CopyAndHash(file, destination);
            });
            var hashes = new Dictionary<string, string>(copied, StringComparer.OrdinalIgnoreCase);
            var receipt = new RecoverySnapshot(root, version, DateTimeOffset.UtcNow, hashes, hive, hive is null ? null : ReadRegistry(hive));
            File.WriteAllText(Path.Combine(partial, "manifest.json"), JsonSerializer.Serialize(receipt));
            receipt.VerifyRequired(Path.Combine(partial, "payload"));
            Directory.Move(partial, snapshot);
            return snapshot;
        }
        finally { if (Directory.Exists(partial)) Directory.Delete(partial, true); }
    }

    private static (string Payload, Dictionary<string, string> Hashes)? Latest(string store, string root)
    {
        if (!Directory.Exists(store)) return null;
        foreach (var directory in Directory.EnumerateDirectories(store, "snapshot-*", Entries)
            .Where(d => !d.EndsWith(".partial", StringComparison.Ordinal)).OrderByDescending(d => Directory.GetCreationTimeUtc(d)))
        {
            try
            {
                var receipt = JsonSerializer.Deserialize<RecoverySnapshot>(File.ReadAllText(Path.Combine(directory, "manifest.json")));
                if (receipt?.Hashes is { } hashes && root.Equals(receipt.Root, StringComparison.OrdinalIgnoreCase))
                    return (Path.Combine(directory, "payload"), new(hashes, StringComparer.OrdinalIgnoreCase));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }
        }
        return null;
    }

    // Most files do not change between versions. Snapshots are never edited, so an equal file of the last one is linked without reading it.
    // Copies keep the write time, so equal size and time mean an unchanged file. The hash list of the installed version catches builds that
    // repeat a time. Damage inside a snapshot is found by Load, before anything is restored.
    private static bool Reuse((string Payload, Dictionary<string, string> Hashes) previous, Dictionary<string, string> installed,
        string relative, FileInfo source, string destination)
    {
        if (!previous.Hashes.TryGetValue(relative, out var saved)) return false;
        if (installed.TryGetValue(relative, out var current) && !current.Equals(saved, StringComparison.OrdinalIgnoreCase)) return false;
        var file = new FileInfo(Path.Combine(previous.Payload, relative));
        return file.Exists && file.Length == source.Length && file.LastWriteTimeUtc == source.LastWriteTimeUtc
            && CreateHardLinkW(destination, file.FullName, IntPtr.Zero);
    }

    private static Dictionary<string, string> InstalledHashes(string root)
    {
        var file = Path.Combine(root, PayloadManifest.FileName);
        try { if (File.Exists(file)) return PayloadManifest.Read(file); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or ArgumentException) { }
        return [];
    }

    private static string CopyAndHash(FileInfo source, string destination)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        using (var input = new FileStream(source.FullName, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.SequentialScan))
        using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1))
        {
            var buffer = new byte[128 * 1024];
            for (int count; (count = input.Read(buffer)) > 0;)
            {
                hash.AppendData(buffer, 0, count);
                output.Write(buffer, 0, count);
            }
        }
        File.SetLastWriteTimeUtc(destination, source.LastWriteTimeUtc);
        return Convert.ToHexString(hash.GetHashAndReset());
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateHardLinkW(string link, string existing, IntPtr security);

    internal static RecoverySnapshot Load(string snapshot, string root)
    {
        var receipt = JsonSerializer.Deserialize<RecoverySnapshot>(File.ReadAllText(Path.Combine(snapshot, "manifest.json")))
            ?? throw new InvalidDataException("Recovery manifest is missing.");
        if (!SetupPath.Normalize(root).Equals(receipt.Root, StringComparison.OrdinalIgnoreCase) ||
            !Regex.IsMatch(receipt.Version, @"^\d+\.\d+\.\d+$"))
            throw new InvalidDataException("Recovery manifest belongs to a different installation or version.");
        var payload = Path.Combine(snapshot, "payload");
        receipt.VerifyRequired(payload);
        if (!receipt.MatchesPayload(payload)) throw new InvalidDataException("Recovery payload checksum mismatch.");
        if (receipt.RegistryHive is not null && receipt.RegistryValues is null)
            throw new InvalidDataException("Recovery registry values are missing.");
        return receipt;
    }

    private void VerifyRequired(string payload)
    {
        foreach (var required in Required)
            if (!Hashes.ContainsKey(required)) throw new InvalidDataException($"Recovery component missing: {required}");
        if (File.ReadAllText(Path.Combine(payload, "VERSION")).Trim() != Version)
            throw new InvalidDataException("Recovery version does not match its receipt.");
    }

    internal bool MatchesPayload(string directory)
    {
        var matches = true;
        Each(Hashes, entry =>
        {
            if (!Volatile.Read(ref matches)) return;
            var file = Resolve(directory, entry.Key);
            if (!File.Exists(file) || Hash(file) != entry.Value) Volatile.Write(ref matches, false);
        });
        return matches;
    }

    // Windows scans every file that is opened, so one file at a time is slow. The first failure is reported as itself.
    private static void Each<T>(IEnumerable<T> items, Action<T> action)
    {
        try { Parallel.ForEach(items, new ParallelOptions { MaxDegreeOfParallelism = Math.Clamp(Environment.ProcessorCount, 2, 8) }, action); }
        catch (AggregateException error) { ExceptionDispatchInfo.Capture(error.Flatten().InnerExceptions[0]).Throw(); }
    }

    internal void RestoreFiles(string snapshot)
    {
        Each(Hashes.Keys, relative => Copy(Resolve(Path.Combine(snapshot, "payload"), relative), Resolve(Root, relative)));
        if (!MatchesPayload(Root)) throw new InvalidDataException("Restored payload checksum mismatch.");
    }

    internal void CheckRegistryWritable()
    {
        if (RegistryMatches()) return;
        using var key = OpenWritableRegistration();
    }

    private bool RegistryMatches() => RegistryHive is null ||
        JsonSerializer.Serialize(ReadRegistry(RegistryHive, required: false)) == JsonSerializer.Serialize(RegistryValues);

    internal void RestoreRegistry()
    {
        if (RegistryMatches()) return;
        using var key = OpenWritableRegistration();
        foreach (var name in key.GetValueNames().Except(RegistryValues!.Keys, StringComparer.OrdinalIgnoreCase)) key.DeleteValue(name);
        foreach (var (name, value) in RegistryValues!)
            key.SetValue(name, Decode(value), value.Kind);
    }

    private RegistryKey OpenWritableRegistration()
    {
        var key = RegistryRoot(RegistryHive!).OpenSubKey(UpdateState.UninstallSubkey, writable: true)
            ?? throw new UnauthorizedAccessException("The previous registry entry cannot be restored without repair.");
        try
        {
            var current = new UpdateState.Installation(null, key.GetValue("InstallLocation") as string);
            if (!current.Matches(Root)) throw new UnauthorizedAccessException("The registry entry belongs to another installation.");
            return key;
        }
        catch { key.Dispose(); throw; }
    }

    internal static void Protect(string snapshot) => File.WriteAllText(Path.Combine(snapshot, ".keep"), DateTimeOffset.UtcNow.ToString("O"));

    internal static void Prune(string store)
    {
        foreach (var directory in Directory.EnumerateDirectories(store, "snapshot-*", Entries)
            .Where(d => Regex.IsMatch(Path.GetFileName(d), @"^snapshot-\d+\.\d+\.\d+-\d{8}T\d{6}-[a-f0-9]{32}$")
                && File.Exists(Path.Combine(d, "manifest.json")) && !File.Exists(Path.Combine(d, ".keep")))
            .OrderByDescending(d => Directory.GetCreationTimeUtc(d)).Skip(2))
            Directory.Delete(directory, true);
    }

    // One scan gives the names, sizes and write times.
    private static IEnumerable<FileInfo> PayloadFiles(DirectoryInfo directory)
    {
        foreach (var file in directory.EnumerateFiles("*", Entries))
            if (IsPayloadFile(file.Name))
                yield return file;
        foreach (var child in directory.EnumerateDirectories("*", Entries))
            if (IsPayloadDirectory(child.Name))
                foreach (var file in PayloadFiles(child)) yield return file;
    }

    private static bool IsPayloadDirectory(string name) => !PrivateDirectories.Contains(name) && !name.StartsWith(".playwright", StringComparison.OrdinalIgnoreCase);
    private static bool IsPayloadFile(string name) => !PrivateExtensions.Contains(Path.GetExtension(name)) &&
        !name.Equals(".env", StringComparison.OrdinalIgnoreCase) && !name.Equals(".monitor-session", StringComparison.OrdinalIgnoreCase);

    private static string Resolve(string root, string relative)
    {
        var parts = relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (!IsPayloadFile(parts[^1]) || parts.SkipLast(1).Any(p => !IsPayloadDirectory(p)))
            throw new InvalidDataException("Recovery manifest contains private runtime data.");
        var path = Path.GetFullPath(Path.Combine(root, relative));
        if (Path.IsPathRooted(relative) || !path.StartsWith(SetupPath.Normalize(root) + "\\", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Invalid recovery path.");
        for (var directory = new FileInfo(path).Directory; directory is not null; directory = directory.Parent)
            if (directory.Exists && directory.Attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("Recovery does not follow directory links.");
        if (File.Exists(path) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Recovery does not follow file links.");
        return path;
    }

    private static void Copy(string source, string destination)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        File.Copy(source, destination, true);
    }

    private static RegistryKey RegistryRoot(string hive) => hive switch
    {
        "HKLM" => Registry.LocalMachine, "HKCU" => Registry.CurrentUser,
        _ => throw new InvalidDataException("Invalid recovery registry hive.")
    };

    private static Dictionary<string, RegistryValue> ReadRegistry(string hive, bool required = true)
    {
        using var key = RegistryRoot(hive).OpenSubKey(UpdateState.UninstallSubkey);
        if (key is null)
            return required ? throw new InvalidDataException("Nexus uninstall registration is missing.") : new();
        return key.GetValueNames().Order(StringComparer.OrdinalIgnoreCase).ToDictionary(name => name,
            name => new RegistryValue(key.GetValueKind(name), JsonSerializer.SerializeToElement(key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames))));
    }

    private static object Decode(RegistryValue value) => value.Kind switch
    {
        RegistryValueKind.String or RegistryValueKind.ExpandString => value.Value.GetString()!,
        RegistryValueKind.DWord => value.Value.GetInt32(),
        RegistryValueKind.QWord => value.Value.GetInt64(),
        RegistryValueKind.MultiString => value.Value.Deserialize<string[]>()!,
        RegistryValueKind.Binary or RegistryValueKind.None => value.Value.GetBytesFromBase64(),
        _ => throw new InvalidDataException("Unsupported uninstall registry value.")
    };
}
