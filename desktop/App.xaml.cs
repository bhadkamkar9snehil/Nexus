using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Windows;

namespace Nexus.Desktop;

public partial class App : System.Windows.Application
{
    private Mutex? _instance;
    private readonly CancellationTokenSource _activation = new();
    private static readonly string ActivationPipe = "Nexus.Desktop.Activation." + Process.GetCurrentProcess().SessionId;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        NexusNotifications.SetProcessIdentity();
        if (e.Args is ["--notify"])
        {
            try
            {
                using var input = Console.OpenStandardInput();
                using var payload = JsonDocument.Parse(input);
                var args = payload.RootElement;
                var title = args.TryGetProperty("title", out var t) ? t.GetString() ?? "" : "";
                var body = args.TryGetProperty("body", out var b) ? b.GetString() ?? "" : "";
                var view = args.TryGetProperty("view", out var v) ? v.GetString() ?? "updates" : "updates";
                NexusNotifications.Show(title, body, view);
                Shutdown();
            }
            catch (Exception error)
            {
                try { Console.Error.WriteLine($"{error.GetType().Name} (0x{error.HResult:X8}): {error.Message}"); } catch { }
                Shutdown(1);
            }
            return;
        }
        NexusNotifications.EnsureProtocolRegistered();
        var route = NexusNotifications.RouteFromProtocol(e.Args.FirstOrDefault());
        _instance = new Mutex(true, @"Local\Nexus.Desktop", out var first);
        if (!first)
        {
            try
            {
                using var client = new NamedPipeClientStream(".", ActivationPipe, PipeDirection.Out, PipeOptions.CurrentUserOnly);
                client.Connect(1500);
                var bytes = Encoding.UTF8.GetBytes(route);
                client.Write(bytes, 0, bytes.Length);
                client.Flush();
            }
            catch (Exception error) when (error is IOException or TimeoutException or UnauthorizedAccessException) { }
            Shutdown();
            return;
        }
        var window = new MainWindow(route);
        MainWindow = window;
        window.Show();
        _ = ListenForActivationAsync(window, _activation.Token);
    }

    private static async Task ListenForActivationAsync(MainWindow window, CancellationToken cancellation)
    {
        try
        {
            while (!cancellation.IsCancellationRequested)
            {
                using var server = new NamedPipeServerStream(ActivationPipe, PipeDirection.In, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await server.WaitForConnectionAsync(cancellation);
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                deadline.CancelAfter(TimeSpan.FromSeconds(1));
                var buffer = new byte[256];
                try
                {
                    var read = await server.ReadAsync(buffer, deadline.Token);
                    var route = read > 0 ? NexusNotifications.NormalizeRoute(Encoding.UTF8.GetString(buffer, 0, read)) : "";
                    await window.Dispatcher.InvokeAsync(() => window.OpenRoute(route));
                }
                catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { }
                catch (IOException) { }
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _activation.Cancel();
        _activation.Dispose();
        _instance?.Dispose();
        base.OnExit(e);
    }
}
