using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

namespace Nexus.Desktop;

internal sealed class TrayIconHost : IDisposable
{
    private const string BaseUrl = "http://127.0.0.1:8769";
    private readonly MainWindow _window;
    private readonly Forms.NotifyIcon _icon;
    private readonly Forms.ContextMenuStrip _menu;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromMilliseconds(1500) };

    internal TrayIconHost(MainWindow window)
    {
        _window = window;
        _menu = new Forms.ContextMenuStrip();
        _menu.Opening += async (_, _) => await RefreshMenuAsync();

        _icon = new Forms.NotifyIcon
        {
            Text = "Nexus Harness",
            Icon = LoadIcon(),
            ContextMenuStrip = _menu,
            Visible = true,
        };
        _icon.MouseClick += (_, e) =>
        {
            if (e.Button == Forms.MouseButtons.Left) _window.OpenView(NexusView.Current);
        };
        _icon.DoubleClick += (_, _) => _window.OpenView(NexusView.Current);
        BuildMenu(null, null, null);
    }

    private static Drawing.Icon LoadIcon()
    {
        try
        {
            var stream = System.Windows.Application.GetResourceStream(new Uri("pack://application:,,,/Assets/Nexus.ico"))?.Stream;
            if (stream is not null) return new Drawing.Icon(stream);
        }
        catch { /* fallback below */ }
        var onDisk = Path.Combine(AppContext.BaseDirectory, "Assets", "Nexus.ico");
        return File.Exists(onDisk) ? new Drawing.Icon(onDisk) : Drawing.SystemIcons.Application;
    }

    private async Task RefreshMenuAsync()
    {
        JsonElement? peersData = null;
        JsonElement? agentsData = null;
        JsonElement? mailData = null;
        string? versionText = null;
        try
        {
            var t1 = _http.GetStringAsync(BaseUrl + "/api/peers");
            var t2 = _http.GetStringAsync(BaseUrl + "/api/agents");
            var t3 = _http.GetStringAsync(BaseUrl + "/api/mail?summary=1");
            var t4 = _http.GetStringAsync(BaseUrl + "/version");
            await Task.WhenAll(
                t1.ContinueWith(t => { if (t.IsCompletedSuccessfully) peersData = JsonDocument.Parse(t.Result).RootElement.Clone(); }),
                t2.ContinueWith(t => { if (t.IsCompletedSuccessfully) agentsData = JsonDocument.Parse(t.Result).RootElement.Clone(); }),
                t3.ContinueWith(t => { if (t.IsCompletedSuccessfully) mailData = JsonDocument.Parse(t.Result).RootElement.Clone(); }),
                t4.ContinueWith(t => { if (t.IsCompletedSuccessfully) versionText = JsonDocument.Parse(t.Result).RootElement.GetProperty("version").GetString(); }));
        }
        catch { /* monitor offline */ }

        _window.Dispatcher.Invoke(() => BuildMenu(peersData, agentsData, mailData, versionText));
    }

    private void BuildMenu(JsonElement? peersData, JsonElement? agentsData, JsonElement? mailData, string? version = null)
    {
        _menu.Items.Clear();

        var online = peersData is not null;
        var selfName = peersData?.TryGetProperty("self", out var self) == true && self.TryGetProperty("name", out var n) ? n.GetString() : Environment.MachineName;
        var title = online ? $"Nexus Harness{(version is not null ? " v" + version : "")} — Online ({selfName})" : "Nexus Harness — Monitor Offline";
        var header = new Forms.ToolStripMenuItem(title) { Enabled = false };
        _menu.Items.Add(header);
        _menu.Items.Add(new Forms.ToolStripSeparator());

        var openItem = new Forms.ToolStripMenuItem("Open Nexus", null, (_, _) => _window.OpenView(NexusView.Current))
        {
            Font = new Drawing.Font(_menu.Font, Drawing.FontStyle.Bold)
        };
        _menu.Items.Add(openItem);

        // Messages
        var chatsMenu = new Forms.ToolStripMenuItem("Messages");
        chatsMenu.DropDownItems.Add("Open Messages", null, (_, _) => _window.OpenView(NexusView.Inbox));
        if (mailData?.TryGetProperty("threads", out var threads) == true && threads.ValueKind == JsonValueKind.Array && threads.GetArrayLength() > 0)
        {
            chatsMenu.DropDownItems.Add(new Forms.ToolStripSeparator());
            var count = 0;
            foreach (var th in threads.EnumerateArray())
            {
                if (count++ >= 6) break;
                var peer = th.TryGetProperty("peer", out var p) ? p.GetString() ?? "peer" : "peer";
                var unread = th.TryGetProperty("unread", out var u) ? u.GetInt32() : 0;
                var preview = th.TryGetProperty("latest", out var latest) && latest.ValueKind == JsonValueKind.Object && latest.TryGetProperty("preview", out var pr) ? pr.GetString() ?? "" : "";
                if (preview.Length > 45) preview = preview[..45] + "...";
                var label = unread > 0 ? $"[{unread} new] {peer}: {preview}" : $"{peer}: {preview}";
                chatsMenu.DropDownItems.Add(label, null, (_, _) => _window.OpenView(NexusView.Inbox));
            }
        }
        _menu.Items.Add(chatsMenu);

        // Agents connected to Nexus, on every computer
        var agents = agentsData?.TryGetProperty("computers", out var computers) == true
            ? computers.EnumerateArray().SelectMany(c => c.GetProperty("agents").EnumerateArray()).Select(a => a.GetProperty("address").GetString() ?? "").ToList()
            : new List<string>();
        var agentsMenu = new Forms.ToolStripMenuItem($"Connected agents ({agents.Count})") { Enabled = agents.Count > 0 };
        foreach (var address in agents.Take(12)) agentsMenu.DropDownItems.Add(address, null, (_, _) => _window.OpenView(NexusView.Inbox));
        _menu.Items.Add(agentsMenu);

        _menu.Items.Add(new Forms.ToolStripSeparator());

        // Important Configurations
        var configMenu = new Forms.ToolStripMenuItem("Configuration");
        configMenu.DropDownItems.Add("Devices & Peers", null, (_, _) => _window.OpenView(NexusView.Devices));
        configMenu.DropDownItems.Add("Settings", null, (_, _) => _window.OpenView(NexusView.Settings));
        configMenu.DropDownItems.Add("Check for Updates", null, (_, _) => _window.OpenView(NexusView.Updates));
        configMenu.DropDownItems.Add("Start / Restart Service", null, async (_, _) => await _window.RestartServiceAsync());
        _menu.Items.Add(configMenu);

        _menu.Items.Add(new Forms.ToolStripSeparator());
        _menu.Items.Add("Exit Nexus", null, (_, _) => _window.ExitApplication());
    }

    public void Dispose()
    {
        _icon.Visible = false;
        _icon.Dispose();
        _menu.Dispose();
        _http.Dispose();
    }
}
