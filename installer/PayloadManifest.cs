using System.Collections.Concurrent;
using System.Security.Cryptography;

namespace Nexus.Installation;

/// <summary>The files of a version with their SHA-256. An update writes only what changed: Windows scans every written program, which took most of the time.</summary>
internal static class PayloadManifest
{
    internal const string FileName = "payload.sha256";
    private static readonly string Libraries = Path.Combine("jev-use", "node_modules") + "\\";
    private static readonly EnumerationOptions Entries = new() { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };

    internal static Dictionary<string, string> Read(string file)
    {
        var entries = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in File.ReadLines(file).Where(line => line.Length > 0))
        {
            if (line.Length < 67 || line[64..66] != "  " || Path.IsPathRooted(line[66..]) || line[66..].Split('\\', '/').Contains(".."))
                throw new InvalidDataException("Invalid payload manifest entry.");
            entries.Add(line[66..], line[..64]);
        }
        return entries;
    }

    /// <summary>Lists the installed files that already equal the new version, and removes files that only the old version had.</summary>
    internal static void Compare(string root, string manifest, string output)
    {
        var next = Read(manifest);
        RemoveOld(root, next);
        var unchanged = new ConcurrentBag<string>();
        Parallel.ForEach(next, Limit, entry => { if (Matches(Path.Combine(root, entry.Key), entry.Value)) unchanged.Add(entry.Key); });
        File.WriteAllLines(output, unchanged.Order(StringComparer.OrdinalIgnoreCase));
    }

    private static readonly ParallelOptions Limit = new() { MaxDegreeOfParallelism = Math.Clamp(Environment.ProcessorCount, 2, 8) };

    private static void RemoveOld(string root, Dictionary<string, string> next)
    {
        // The library folder belongs to Nexus. Elsewhere only unmodified files that the installed version listed are removed.
        var libraries = Path.Combine(root, Libraries);
        var old = !Directory.Exists(libraries) ? [] : Directory.EnumerateFiles(libraries, "*", Entries)
            .Where(file => !next.ContainsKey(Path.GetRelativePath(root, file))).ToList();
        var installed = Path.Combine(root, FileName);
        if (File.Exists(installed))
            old.AddRange(Read(installed).Where(entry => !next.ContainsKey(entry.Key) && Matches(Path.Combine(root, entry.Key), entry.Value))
                .Select(entry => Path.Combine(root, entry.Key)));
        Parallel.ForEach(old.Distinct(StringComparer.OrdinalIgnoreCase), Limit, file =>
        {
            try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        });
        if (old.Count == 0 || !Directory.Exists(libraries)) return;
        foreach (var folder in Directory.EnumerateDirectories(libraries, "*", Entries).OrderByDescending(folder => folder.Length))
            if (!Directory.EnumerateFileSystemEntries(folder).Any())
                try { Directory.Delete(folder); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    private static bool Matches(string file, string expected)
    {
        try
        {
            if (!File.Exists(file) || File.GetAttributes(file).HasFlag(FileAttributes.ReparsePoint)) return false;
            using var stream = File.OpenRead(file);
            return Convert.ToHexString(SHA256.HashData(stream)).Equals(expected, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
    }

    internal static void SelfTest()
    {
        var parent = Directory.CreateTempSubdirectory("nexus-manifest-test-").FullName;
        try
        {
            var root = Path.Combine(parent, "root");
            string Put(string name, string text)
            {
                var file = Path.Combine(root, name);
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                File.WriteAllText(file, text);
                return file;
            }
            static string Line(string name, string text) => $"{Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)))}  {name}";
            Put("same.mjs", "same"); Put("changed.mjs", "old");
            var gone = Put("gone.mjs", "gone"); var edited = Put("edited.mjs", "edited by the user"); var user = Put("notes.txt", "user file");
            var library = Put(@"jev-use\node_modules\old\index.js", "old library");
            File.WriteAllLines(Path.Combine(root, FileName), [Line("same.mjs", "same"), Line("changed.mjs", "old"), Line("gone.mjs", "gone"), Line("edited.mjs", "original")]);
            var manifest = Path.Combine(parent, "next"); var output = Path.Combine(parent, "unchanged");
            File.WriteAllLines(manifest, [Line("same.mjs", "same"), Line("changed.mjs", "new"), Line("added.mjs", "added")]);
            Compare(root, manifest, output);
            if (!File.ReadAllLines(output).SequenceEqual(["same.mjs"])) throw new Exception("Unchanged file detection failed.");
            if (File.Exists(gone) || File.Exists(library) || Directory.Exists(Path.GetDirectoryName(library))) throw new Exception("Files of the old version were left behind.");
            if (!File.Exists(edited) || !File.Exists(user)) throw new Exception("A user's file was removed.");
            File.WriteAllLines(manifest, [Line(@"..\outside.txt", "x")]);
            try { Compare(root, manifest, output); }
            catch (InvalidDataException) { Console.WriteLine("Native payload comparison tests passed."); return; }
            throw new Exception("A manifest path outside the installation was accepted.");
        }
        finally { Directory.Delete(parent, true); }
    }
}
