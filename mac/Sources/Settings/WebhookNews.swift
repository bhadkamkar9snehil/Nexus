import AppKit
import SwiftUI

private struct HookEvents: Decodable, Sendable {
    struct Event: Decodable, Sendable { var id: JSON?, at: Double?, title: String? }
    var events: [Event]?
}

/// The address and secret to enter in GitLab, and what has arrived. Read only while it is open.
struct WebhookNews: View {
    private let news = Feed<HookEvents>.at("/webhook-events", every: .seconds(10))
    @Local private var hook: (url: String, secret: String)?
    @Local private var copied = ""
    @Local private var action = Action()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SettingsNote("With this address in the GitLab project, new versions show up at once. Without it, Nexus looks every 30 minutes.")
            if let hook {
                Text(hook.url).font(.callout.monospaced()).textSelection(.enabled).lineLimit(2).truncationMode(.middle).help(hook.url)
                HStack {
                    Button(copied == "url" ? "Copied" : "Copy address") { copy("url", hook.url) }
                    Button(copied == "secret" ? "Copied" : "Copy secret") { copy("secret", hook.secret) }
                }
            } else {
                Button("Show address") { show() }.disabled(action.busy)
            }
            ActionNote(action: action)
            let events = Array((news.value?.events ?? []).prefix(8))
            ForEach(events.indices, id: \.self) { index in
                let event = events[index]
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let at = event.at { Text(Words.date(at).formatted(.dateTime.hour().minute().second())).foregroundStyle(.secondary).monospacedDigit() }
                    Text(event.title ?? "").lineLimit(2).help(event.title ?? "")
                }.font(.callout)
            }
        }.following(news)
    }
    private func show() {
        action.run {
            let reply = try await API.host(["type": "updates.webhook"])
            guard let url = reply["url"].string, let secret = reply["secret"].string else { throw NexusError("The Nexus app did not respond.") }
            hook = (url, secret)
        }
    }
    private func copy(_ what: String, _ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        copied = what
    }
}
