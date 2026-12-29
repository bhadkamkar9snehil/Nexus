using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.Win32;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace Nexus.Desktop;

internal enum NexusView : byte { Current, Inbox, Updates, Mail, Devices, Settings }

internal static partial class NexusNotifications
{
    internal const string AppId = "Nexus.Harness";
    private const string Scheme = "nexus-harness";

    [GeneratedRegex("^[a-zA-Z0-9/_%.-]{1,200}$")]
    private static partial Regex SafeRoutePattern();

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    internal static void SetProcessIdentity() => _ = SetCurrentProcessExplicitAppUserModelID(AppId);

    internal static void EnsureProtocolRegistered()
    {
        try
        {
            var exe = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(exe)) return;
            using var root = Registry.CurrentUser.CreateSubKey($@"Software\Classes\{Scheme}");
            root.SetValue("", "URL:Nexus");
            root.SetValue("URL Protocol", "");
            using var icon = root.CreateSubKey("DefaultIcon");
            icon.SetValue("", $"\"{exe}\",0");
            using var cmd = root.CreateSubKey(@"shell\open\command");
            cmd.SetValue("", $"\"{exe}\" \"%1\"");
        }
        catch { /* best-effort per-user registration */ }
    }

    internal static string RouteFromView(NexusView view) => view switch
    {
        NexusView.Inbox or NexusView.Mail => "inbox",
        NexusView.Devices => "peers",
        NexusView.Updates => "updates",
        NexusView.Settings => "settings",
        _ => ""
    };

    internal static string NormalizeRoute(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var clean = raw.Trim().TrimStart('#', '/').TrimEnd('/');
        if (clean.Equals("mail", StringComparison.OrdinalIgnoreCase)) return "inbox";
        if (clean.Equals("devices", StringComparison.OrdinalIgnoreCase)) return "peers";
        return SafeRoutePattern().IsMatch(clean) ? clean : "";
    }

    internal static string RouteFromProtocol(string? uri)
    {
        if (string.IsNullOrWhiteSpace(uri)) return "";
        var trimmed = uri.Trim();
        if (!trimmed.StartsWith(Scheme + ":", StringComparison.OrdinalIgnoreCase)) return "";
        return NormalizeRoute(trimmed[(Scheme.Length + 1)..]);
    }

    internal static void Show(string title, string body, NexusView destination, Action<string>? onActivate = null) =>
        Show(title, body, RouteFromView(destination), onActivate);

    internal static void Show(string title, string body, string? route, Action<string>? onActivate = null)
    {
        var clean = NormalizeRoute(route);
        if (string.IsNullOrEmpty(clean)) clean = "updates";
        var address = $"{Scheme}:{clean}";
        var action = clean.StartsWith("inbox", StringComparison.OrdinalIgnoreCase) ? "Open Messages" : "Open Nexus";
        var markup = new XElement("toast",
            new XAttribute("activationType", "protocol"), new XAttribute("launch", address),
            new XElement("visual", new XElement("binding", new XAttribute("template", "ToastGeneric"),
                new XElement("text", Limit(title, 80)), new XElement("text", Limit(body, 200)))),
            new XElement("actions", new XElement("action", new XAttribute("content", action),
                new XAttribute("activationType", "protocol"), new XAttribute("arguments", address))));
        var document = new XmlDocument();
        document.LoadXml(markup.ToString(SaveOptions.DisableFormatting));
        var toast = new ToastNotification(document);
        if (onActivate is not null)
        {
            toast.Activated += (_, args) =>
            {
                var argUri = (args as ToastActivatedEventArgs)?.Arguments;
                var target = RouteFromProtocol(argUri);
                onActivate(string.IsNullOrEmpty(target) ? clean : target);
            };
        }
        ToastNotificationManager.CreateToastNotifier(AppId).Show(toast);
    }

    private static string Limit(string text, int length) => string.Concat(
        text.EnumerateRunes().Where(rune => rune.Value >= 32 && rune.Value is not (0xfffe or 0xffff))
            .Take(length).Select(rune => rune.ToString()));
}
