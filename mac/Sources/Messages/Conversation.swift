// The open conversation: its header, filters, messages or calls, and the composer.
import SwiftUI

struct ConversationPane: View {
    let peer: Peer, activeName: String
    let model: ConversationModel
    @Binding var inspect: Bool
    let toggleSaved: (String) -> Void
    private let mail = Feeds.mail

    var body: some View {
        let feed = activeName.isEmpty ? nil : Feeds.conversation(activeName)
        let problem = feed?.error ?? mail.error ?? Feeds.peers.error
        VStack(spacing: 0) {
            ConversationHeader(peer: peer, model: model, inspect: $inspect)
            Divider()
            if model.filtering || model.filter.narrowed { ConversationFilterBar(peer: peer.name, model: model); Divider() }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Color.dangerText)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 6)
            }
            if model.view == .chat {
                ConversationHistory(model: model, name: peer.name, empty: emptyWords(feed), toggleSaved: toggleSaved) { await feed?.refresh() }
            } else {
                ConversationCalls(model: model, name: peer.name)
            }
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

private struct ConversationHeader: View {
    let peer: Peer
    let model: ConversationModel
    @Binding var inspect: Bool

    var body: some View {
        HStack(spacing: 8) {
            Text(model.selectedThread?.label ?? peer.name).font(.headline).lineLimit(1).truncationMode(.middle)
                .help(model.selectedThread?.label ?? peer.name).accessibilityAddTraits(.isHeader)
            if let identity = speaking {
                // Left out rather than shortened to nothing.
                ViewThatFits(in: .horizontal) { AgentIdentity(profile: identity.profile, runtime: identity.runtime); Color.clear.frame(width: 0, height: 0) }
                    .layoutPriority(-1)
            }
            Spacer(minLength: 4)
            Picker("View", selection: Binding(get: { model.view }, set: { model.view = $0; model.traced = "" })) {
                ForEach(ConversationView.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.labelsHidden().fixedSize()
            Toggle(isOn: Binding(get: { model.filtering || model.filter.narrowed }, set: { _ in model.filtering.toggle() })) {
                Label("Filter messages", systemImage: "line.3.horizontal.decrease.circle")
            }.toggleStyle(.button).labelStyle(.iconOnly).help("Filter messages")
            Toggle(isOn: $inspect) { Label("Related work", systemImage: "checklist") }.toggleStyle(.button).labelStyle(.iconOnly).help("Related work")
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }

    /// The agent that last wrote, or the one that is working right now.
    private var speaking: (profile: String, runtime: String?)? {
        let last = model.inThread.last { $0.box == "in" && ($0.fromAgent ?? $0.senderProfile)?.isEmpty == false }
        let spoke = last?.fromAgent ?? last?.senderProfile
        let busy = (Feeds.fleet.value?.agents ?? []).filter { $0.peer == peer.name && $0.busy == true }
        let current = busy.first { $0.id == spoke } ?? (busy.count == 1 ? busy[0] : nil)
        guard let profile = current?.id ?? spoke else { return nil }
        return (profile, current?.runtime)
    }
}

/// An agent's name with a small mark that tells agents apart.
struct AgentIdentity: View {
    let profile: String
    var runtime: String?
    private static let marks = ["sparkle", "diamond", "safari", "chevron.left.forwardslash.chevron.right", "sparkles"]
    private static let runtimes = ["claude": 1, "hermes": 2, "codex": 3, "antigravity": 4]

    var body: some View {
        let mark = Self.runtimes[(runtime ?? profile).lowercased()] ?? Int(profile.utf16.reduce(UInt32(0)) { $0 &* 31 &+ UInt32($1) } % UInt32(Self.marks.count))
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
        .onChange(of: model.filter) { model.traced = "" }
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
        let known = (Feeds.fleet.value?.agents ?? []).filter { $0.peer == peer }.map(\.id)
        let seen = (model.messages ?? []).flatMap { [$0.fromAgent, $0.senderProfile, $0.targetAgent].compactMap { $0 } }
        return Set(known + seen + [model.filter.agent]).filter { !$0.isEmpty }.sorted()
    }
}

/// The calls made for the messages on screen: as a list, a graph or what was kept of each.
private struct ConversationCalls: View {
    let model: ConversationModel, name: String
    @Local private var evidence = false
    private let feed = Feeds.runs

    var body: some View {
        VStack(spacing: 0) {
            if !model.traced.isEmpty {
                HStack {
                    Text("Calls of one message").font(.callout).foregroundStyle(.secondary)
                    Button("Show all") { model.traced = "" }.buttonStyle(.borderless)
                    Spacer()
                }.padding(.horizontal, 14).padding(.vertical, 6)
            }
            if model.view == .evidence {
                let messages = model.tracedMessages
                DisclosureGroup(Words.many(messages.count, "message"), isExpanded: $evidence) {
                    if evidence {
                        ScrollView {
                            LazyVStack(alignment: .leading, spacing: 12) {
                                ForEach(messages) { message in
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack {
                                            Text(message.fromAgent ?? message.senderProfile ?? (message.outgoing ? "You" : name)).lineLimit(1)
                                            Spacer()
                                            Text(Words.time(message.at)).monospacedDigit()
                                        }.font(.caption).foregroundStyle(.secondary)
                                        MessageContent(message: message, presented: model.presentation(message))
                                    }
                                    Divider()
                                }
                            }.padding(.top, 8)
                        }.frame(maxHeight: 220)
                    }
                }.padding(.horizontal, 14).padding(.vertical, 6)
                Divider()
            }
            if let all = feed.value {
                ExecutionView(runs: model.runs(all), mode: model.view == .graph ? .graph : model.view == .evidence ? .evidence : .list)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Empty(feed.error ?? "Loading…").frame(maxHeight: .infinity)
            }
        }
        .following(feed)
    }
}
