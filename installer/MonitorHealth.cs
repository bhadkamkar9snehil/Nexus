using System.IO;
using System.Net.Http;
using System.Text.Json;

namespace Nexus.Installation;

internal sealed record MonitorHealth(string Root, int Pid, bool Managed)
{
    private static readonly HttpClient Http = new(new HttpClientHandler { UseProxy = false })
    {
        Timeout = TimeSpan.FromSeconds(2),
        MaxResponseContentBufferSize = 16 * 1024
    };

    internal static MonitorHealth? Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        var body = document.RootElement;
        if (body.GetProperty("application").GetString() != "shared-computer-use-monitor") return null;
        var directory = body.GetProperty("root").GetString();
        var pid = body.GetProperty("pid").GetInt32();
        if (directory is null || !Path.IsPathFullyQualified(directory) || pid <= 0) return null;
        return new(Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory)), pid, body.GetProperty("managed").GetBoolean());
    }

    internal static async Task<MonitorHealth?> ReadAsync()
    {
        try { return Parse(await Http.GetStringAsync("http://127.0.0.1:8769/monitor-status")); }
        catch { return null; }
    }

    internal bool MatchesManagedRoot(string root) => Managed && Root.Equals(root, StringComparison.OrdinalIgnoreCase);
}
