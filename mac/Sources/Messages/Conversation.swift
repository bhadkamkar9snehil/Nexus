// The open conversation: its filters, its messages and the composer.
import SwiftUI

struct ConversationPane: View {
    let peer: Peer, activeName: String
    let model: ConversationModel
    let toggleSaved: (String) -> Void
    private let mail = Feeds.mail

    var body: some View {
        let feed = activeName.isEmpty ? nil : Feeds.conversation(activeName)
        let problem = feed?.error ?? mail.error ?? Feeds.messagePeers.error
        VStack(spacing: 0) {
            if model.filtering || model.filter.narrowed { ConversationFilterBar(peer: peer.name, model: model); Divider() }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Color.dangerText)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 6)
            }
            ConversationHistory(model: model, name: peer.label, empty: emptyWords(feed), toggleSaved: toggleSaved) { await feed?.refresh() }
            if !activeName.isEmpty {
                Divider()
                Composer(peer: peer, model: model) { await feed?.refresh(); await Feeds.mail.refresh() }.id(activeName)
            }
        }
    }
    private func emptyWords(_ feed: Feed<MailThread>?) -> String {
        if activeName.isEmpty { return "Pairing pending" }
        if model.messages != nil { return "No messages yet" }
        return feed?.error != nil ? "Messages unavailable" : "Loading messages."
    }
}

/// An agent's name with a small mark that tells agents apart.
struct AgentIdentity: View {
    let profile: String
    private static let marks = ["sparkle", "diamond", "safari", "chevron.left.forwardslash.chevron.right", "sparkles"]
    private static let apps = ["claude": 1, "claude-code": 1, "hermes": 2, "codex": 3, "t3-code": 4]
    /// "claude-code-3fa2c1" is one session of claude-code.
    static func app(_ agent: String) -> String { agent.replacing(/-[0-9a-f]{6}$/, with: "") }

    var body: some View {
        let app = Self.app(profile), mark = Self.apps[app] ?? Int(app.utf16.reduce(UInt32(0)) { $0 &* 31 &+ UInt32($1) } % UInt32(Self.marks.count))
        HStack(spacing: 4) {
            Image(systemName: Self.marks[mark]).foregroundStyle(.secondary).accessibilityHidden(true)
            Text(profile).lineLimit(1).truncationMode(.middle)
        }
        .font(.callout).frame(maxWidth: 180, alignment: .leading).fixedSize(horizontal: false, vertical: true).help(profile)
    }
}

private struct ConversationFilterBar: View {
    let peer: String
    @Bindable var model: ConversationModel

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { search.frame(minWidth: 140); choices }
            VStack(alignment: .leading, spacing: 6) { search; HStack(spacing: 8) { choices } }
        }
        .padding(.horizontal, 14).padding(.vertical, 6)
    }
    private var search: some View {
        TextField("Search messages", text: $model.filter.query).textFieldStyle(.roundedBorder).accessibilityLabel("Search messages")
    }
    @ViewBuilder private var choices: some View {
        Picker("Show", selection: $model.filter.scope) { ForEach(MessageScope.allCases, id: \.self) { Text($0.label).tag($0) } }.labelsHidden().fixedSize()
        Picker("Agent", selection: $model.filter.agent) {
            Text("All agents").tag("")
            ForEach(names, id: \.self) { Text($0).tag($0) }
        }.labelsHidden().frame(maxWidth: 160)
        if model.filter.narrowed { Button("Clear") { model.filter = MessageFilter() }.buttonStyle(.borderless) }
    }
    private var names: [String] {
        let known = (Feeds.running.value?.on(peer) ?? []).map { String($0.address.dropFirst(peer.count + 1)) }
        let seen = (model.messages ?? []).flatMap { [$0.fromAgent, $0.toAgent].compactMap { $0 } }
        return Set(known + seen + [model.filter.agent]).filter { !$0.isEmpty }.sorted()
    }
}
