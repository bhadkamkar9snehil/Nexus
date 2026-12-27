using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;

namespace Nexus.Installation;

/// <summary>Connects to a host with several addresses without waiting for a dead one: Windows alone gives each address about 20 seconds.</summary>
internal static class QuickConnect
{
    private static readonly TimeSpan Headstart = TimeSpan.FromMilliseconds(250);

    internal static SocketsHttpHandler Handler(bool redirect) => new()
    {
        AllowAutoRedirect = redirect,
        ConnectCallback = async (context, ct) =>
        {
            var addresses = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, ct);
            return new NetworkStream(await FirstAsync(addresses, context.DnsEndPoint.Port, OpenAsync, ct), ownsSocket: true);
        },
    };

    private static async Task<Socket> OpenAsync(IPAddress address, int port, CancellationToken ct)
    {
        var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try { await socket.ConnectAsync(address, port, ct); return socket; }
        catch { socket.Dispose(); throw; }
    }

    /// <summary>Starts the next address when the last one fails or stays silent for a moment; the first connection wins.</summary>
    internal static async Task<T> FirstAsync<T>(IReadOnlyList<IPAddress> addresses, int port,
        Func<IPAddress, int, CancellationToken, Task<T>> open, CancellationToken ct) where T : IDisposable
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var running = new List<Task<T>>();
        Exception error = new SocketException((int)SocketError.HostNotFound);
        try
        {
            for (var next = 0; next < addresses.Count || running.Count > 0;)
            {
                if (next < addresses.Count) running.Add(open(addresses[next++], port, stop.Token));
                var wait = next < addresses.Count ? Task.Delay(Headstart, stop.Token) : Task.Delay(Timeout.Infinite, stop.Token);
                var done = await Task.WhenAny(running.Cast<Task>().Append(wait));
                ct.ThrowIfCancellationRequested();
                if (done is not Task<T> finished) continue;
                running.Remove(finished);
                try { return await finished; }
                catch (Exception ex) when (ex is SocketException or IOException) { error = ex; }
            }
            throw error;
        }
        finally
        {
            stop.Cancel();
            foreach (var late in running) _ = late.ContinueWith(t => { if (t.IsCompletedSuccessfully) t.Result.Dispose(); else _ = t.Exception; }, TaskScheduler.Default);
        }
    }
}
