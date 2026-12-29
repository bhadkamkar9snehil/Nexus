import SwiftUI

private struct AppList: Decodable, Sendable {
    struct App: Decodable, Identifiable, Sendable { var id: String, name: String, installed: Bool, connected: Bool }
    var apps: [App]?
}

/// The apps with agents on this Mac. One click gives an app every Nexus tool.
struct AppsSettings: View {
    private let feed = Feed<AppList>.at("/api/apps", every: .seconds(60))
    @Local private var action = Action()
    @Local private var connecting = ""

    var body: some View {
        SettingsForm {
            Section("Apps that use Nexus") {
                ForEach(feed.value?.apps ?? []) { app in
                    HStack(spacing: 12) {
                        Text(app.name)
                        Spacer()
                        if app.connected { StateLabel("passed", label: "Connected") } else if !app.installed { Text("Not installed").foregroundStyle(.secondary) }
                        if app.installed { Button(connecting == app.id ? "Connecting…" : app.connected ? "Connect again" : "Connect") { connect(app.id) }.disabled(action.busy) }
                    }
                }
                if feed.value == nil { SettingsNote(feed.error ?? "Loading…") }
                ActionNote(action: action)
            }
        }.following(feed)
    }
    private func connect(_ id: String) {
        guard !action.busy else { return }
        connecting = id
        action.run {
            defer { connecting = "" }
            action.note = try await API.post("/api/apps", ["id": .string(id)])["message"].string ?? ""
            await feed.refresh()
        }
    }
}
