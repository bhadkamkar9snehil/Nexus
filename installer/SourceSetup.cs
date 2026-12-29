using System.Text.Json;
using System.Diagnostics;
using System.Security.Cryptography;

namespace Nexus.Installation;

internal static partial class Program
{
    private static async Task ConfigureLocalTextAsync(string root)
    {
        var config = Path.Combine(root, "jev-browse", ".env");
        if (File.Exists(config))
            throw new IOException(@"jev-browse\.env already exists. Existing text model settings were preserved.");
        var installed = Path.Combine(Local, @"Programs\Ollama\ollama.exe");
        var ollama = FindAgent("ollama") ?? installed;
        if (!File.Exists(ollama)) throw new FileNotFoundException("Install and start Ollama first.");
        const string model = "qwen2.5:1.5b";
        Console.WriteLine("Downloading the local text model (approximately 1 GB).");
        if ((await Run(ollama, ["pull", model], timeoutMinutes: 30)).ExitCode != 0)
            throw new InvalidOperationException("The local model download failed. Start Ollama and try again.");
        var temporary = config + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllLines(temporary, ["TEXT_MODEL_API_KEY=ollama", "TEXT_MODEL_BASE_URL=http://127.0.0.1:11434/v1",
                "TEXT_MODEL=" + model, "TEXT_MODEL_OMIT_REASONING=1"]);
            File.Move(temporary, config);
        }
        finally { File.Delete(temporary); }
        Console.WriteLine("Local browser text model configured. Keep Ollama running while using browser text tasks.");
    }

    private static async Task EnsureSourceHelperAsync(string root)
    {
        var helper = Path.Combine(root, "Nexus.UpdateHelper.exe");
        if (File.Exists(helper)) return;
        var git = Path.Combine(root, ".git");
        if (!File.Exists(git) && !Directory.Exists(git))
            throw new FileNotFoundException("Native monitor helper missing. Use a complete Nexus deployment bundle.");
        var stage = Directory.CreateTempSubdirectory("nexus-helper-").FullName;
        var stagedHelper = helper + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var output = Path.Combine(stage, "publish");
            var result = await Run("dotnet", ["publish", Path.Combine(root, "installer", "Nexus.Setup.csproj"),
                "-c", "Release", "-o", output, "--artifacts-path", Path.Combine(stage, "artifacts"),
                "-p:OutputType=WinExe", "-p:AssemblyName=Nexus.UpdateHelper"], root, timeoutMinutes: 5);
            if (result.ExitCode != 0) throw new InvalidOperationException("Source native helper build failed.");
            File.Copy(Path.Combine(output, "Nexus.UpdateHelper.exe"), stagedHelper);
            try { File.Move(stagedHelper, helper); }
            catch (IOException) when (File.Exists(helper)) { }
        }
        finally
        {
            File.Delete(stagedHelper);
            Directory.Delete(stage, recursive: true);
        }
    }

    private static async Task InstallSourceAsync(string root, string[] options)
    {
        if (root.Split(Path.DirectorySeparatorChar).Contains("AppData", StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException("Clone into Documents or another ordinary folder outside AppData.");
        if (options.Any(option => option is not ("--driver" or "--search" or "--register" or "--bundled")))
            throw new ArgumentException("Unknown source setup option.");
        var node = FindAgent("node") ?? throw new FileNotFoundException("Node.js 22 or later is required.");
        var version = await Require(node, ["--version"]);
        if (!Version.TryParse(version.TrimStart('v'), out var parsed) || parsed.Major < 22)
            throw new InvalidOperationException("Node.js 22 or later is required.");
        var powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        if (options.Contains("--search")) await InstallSourceSearchAsync();
        var driver = FindAgent("cua-driver");
        if (driver is null && options.Contains("--driver"))
        {
            var script = Path.Combine(Path.GetTempPath(), $"nexus-cua-install-{Guid.NewGuid():N}.ps1");
            try
            {
                using var pin = JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(root, "runtimes.json")));
                var release = pin.RootElement.GetProperty("cua").GetProperty("version").GetString();
                using var http = new HttpClient();
                await File.WriteAllBytesAsync(script, await http.GetByteArrayAsync($"https://github.com/trycua/cua/releases/download/cua-driver-rs-v{release}/install.ps1"));
                await Require(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Release", release!, "-AutoStart", "-NoConnect"]);
                driver = Path.Combine(Local, @"Programs\Cua\cua-driver\bin\cua-driver.exe");
            }
            finally { File.Delete(script); }
        }
        if (!File.Exists(driver)) throw new FileNotFoundException("Install Cua Driver first, or rerun with -InstallDriver.");
        await PrepareSourceDependenciesAsync(root, options.Contains("--bundled"));
        Console.WriteLine(await Require(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", Path.Combine(root, "Test-Package.ps1")]));
        if (options.Contains("--register")) await RegisterAgentsAsync(root, node, driver, async (label, run) =>
        {
            if (label is not ("Claude Code hooks" or "New names of the servers and tools")) { await run(); return; }
            try { await run(); }
            catch (Exception error) { Console.Error.WriteLine($"{label} failed: {error.Message}"); }
        });
        Console.WriteLine("Installed. Enroll your TypeSafe key with the native key-save command, then reconnect agents.");
    }

    internal static async Task PrepareSourceDependenciesAsync(string root, bool bundled)
    {
        var package = Path.Combine(root, "jev-use");
        var modules = Path.Combine(package, "node_modules");
        var lockfile = Path.Combine(package, "package-lock.json");
        var marker = bundled ? Path.Combine(root, ".bundled-lock.sha256") : Path.Combine(modules, ".harness-lock.sha256");
        if (bundled || Directory.Exists(modules))
        {
            if (File.Exists(marker) && File.Exists(Path.Combine(modules, "tsx", "dist", "loader.mjs")))
            {
                try
                {
                    VerifyHash(lockfile, File.ReadAllText(marker).Trim());
                    Console.WriteLine("Dependencies already match the recorded lockfile; reusing them.");
                    return;
                }
                catch (InvalidDataException) { }
            }
            throw new InvalidDataException(bundled ? "Bundled dependencies do not match the lockfile. Use a fresh deployment bundle."
                : "Existing node_modules was preserved. Stop agents using this installation and use a fresh checkout for the dependency update.");
        }

        var stage = Path.Combine(package, $".harness-npm-{Guid.NewGuid():N}");
        Directory.CreateDirectory(stage);
        try
        {
            File.Copy(Path.Combine(package, "package.json"), Path.Combine(stage, "package.json"));
            var stagedLock = Path.Combine(stage, "package-lock.json");
            File.Copy(lockfile, stagedLock);
            var result = await Run(FindAgent("npm") ?? throw new FileNotFoundException("npm is missing."), ["ci", "--ignore-scripts"], stage, timeoutMinutes: 15);
            if (result.ExitCode != 0) throw new InvalidOperationException("Staged npm dependency install failed; the active installation was not changed.");
            using (var file = File.OpenRead(stagedLock))
                File.WriteAllText(Path.Combine(stage, "node_modules", ".harness-lock.sha256"), Convert.ToHexString(SHA256.HashData(file)));
            Directory.Move(Path.Combine(stage, "node_modules"), modules);
        }
        finally
        {
            try { Directory.Delete(stage, recursive: true); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }

    private static async Task InstallSourceSearchAsync()
    {
        var links = Path.Combine(Local, @"Microsoft\WinGet\Links");
        var package = Path.Combine(Local, @"Microsoft\WinGet\Packages\SkyLLC.UFFS_Microsoft.Winget.Source_8wekyb3d8bbwe\uffs-windows-x64");
        string? Locate(string name) => new[] { Path.Combine(links, name + ".exe"), Path.Combine(package, name + ".exe"), FindAgent(name) }.FirstOrDefault(File.Exists);
        if (Locate("uffs") is null)
            await Require("winget.exe", ["install", "--id", "SkyLLC.UFFS", "--exact", "--source", "winget", "--accept-source-agreements", "--accept-package-agreements", "--silent", "--disable-interactivity"]);
        await InstallBrokerAsync(() => Locate("uffs-broker") ?? throw new FileNotFoundException("UFFS broker executable missing."));
    }
}
