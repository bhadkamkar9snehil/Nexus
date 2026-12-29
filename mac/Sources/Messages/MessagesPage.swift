// Conversations with other computers and their agents. The list and the thread fill the window.
import SwiftUI

extension Peer {
    var mayChat: Bool { allow?.chat == true }
    var mayTarget: Bool { mayChat && (own == true || allow?.fleet == true) }
    var reachable: Bool { enabled && (allow?.chat == true || allow?.mail == true) }
}
extension Feeds {
    @MainActor static func conversation(_ peer: String) -> Feed<MailThread> { .at("/api/mail?peer=" + API.part(peer), every: .seconds(2)) }
}

struct MessagesPage: View {
    let peer: String
    @Environment(Router.self) private var router
    @Environment(ServiceStatus.self) private var status
    @AppStorage("nexus.quiet") private var quiet = false
    @Local private var model = ConversationModel()
    @Local private var delivery = false
    @Local private var inspect = false
    /// The conversation shown when the address names none. It stays, so that new mail never switches it under a draft.
    @Local private var pinned = ""
    @AppStorage("nexus.saved-messages") private var savedText = "[]"
    private let peers = Feeds.peers, mail = Feeds.mail, fleet = Feeds.fleet

    var body: some View {
        Group {
            if delivery { DeliveryView() }
            else if let info = peers.value {
                if info.peers.isEmpty { nobody } else { chat(info.peers) }
            } else { Empty(peers.error ?? "Loading…") }
        }
        .safeAreaInset(edge: .top, spacing: 0) { if status.silenced, !quiet { silenced } }
        .following(peers).following(mail).following(fleet)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if delivery { Button("Back to messages", systemImage: "bubble.left.and.bubble.right") { delivery = false }.labelStyle(.titleAndIcon) }
                else { Button("Delivery", systemImage: "paperplane") { delivery = true }.labelStyle(.titleAndIcon).help("What happened to messages after Send") }
            }
        }
        .onChange(of: savedText, initial: true) { model.saved = Set((try? JSON(parsing: savedText))?.array.compactMap(\.string) ?? []) }
    }

    private var silenced: some View {
        HStack(spacing: 10) {
            Label("Notifications are off for Nexus, so new messages arrive without a banner.", systemImage: "bell.slash.fill")
            Spacer()
            Button("Turn On in System Settings…") { Permissions.allowNotifications() }
            Button("Keep Off") { quiet = true }.buttonStyle(.borderless)
        }.font(.callout).padding(.horizontal, 14).padding(.vertical, 8).background(.bar)
    }
    private var nobody: some View {
        ContentUnavailableView {
            Label("No computers paired yet", systemImage: "desktopcomputer.and.arrow.down")
        } description: {
            Text("Messages from your other computers and their agents appear here.")
        } actions: {
            Button("Pair a computer") { router.open(.settings, "devices") }
        }
    }

    private func toggleSaved(_ id: String) {
        var next = model.saved
        if next.remove(id) == nil { next.insert(id) }
        model.saved = next
        savedText = (try? String(decoding: JSONEncoder().encode(next.sorted()), as: UTF8.self)) ?? savedText
    }

    private var summaries: [String: ThreadSummary] {
        Dictionary((mail.value?.threads ?? []).map { ($0.peer, $0) }) { $1 }
    }

    private func chat(_ all: [Peer]) -> some View {
        let latest = summaries
        let ordered = all.enumerated().sorted { a, b in
            let (x, y) = (latest[a.element.name]?.latest?.at ?? 0, latest[b.element.name]?.latest?.at ?? 0)
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
        let active = all.first { $0.name == peer } ?? all.first { $0.name == pinned }
        let fallback = mail.value != nil || mail.error != nil ? ordered.first?.name ?? "" : ""
        let name = active?.paired == true ? active!.name : ""
        return GeometryReader { area in
            // On a narrow window the inspector takes the place of the list.
            let listed = !(inspect && area.size.width < 760)
            HStack(spacing: 0) {
                if listed {
                    ConversationList(peers: ordered, summaries: latest, active: active?.name ?? "", model: model) { next in
                        router.open(Route(.messages, "", next))
                    }.frame(width: min(250, max(190, area.size.width * 0.26)))
                    Divider()
                }
                Group {
                    if let active { ConversationPane(peer: active, activeName: name, model: model, inspect: $inspect, toggleSaved: toggleSaved).id(active.name) }
                    else { Empty(fallback.isEmpty ? "Loading messages." : "Choose a conversation.") }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
                if inspect {
                    Divider()
                    ConversationInspector(peer: active?.name ?? "", model: model) { inspect = false }.frame(width: 260)
                }
            }
            .frame(width: area.size.width, height: area.size.height)
        }
        .onChange(of: fallback, initial: true) { if pinned.isEmpty || !all.contains(where: { $0.name == pinned }) { pinned = fallback } }
        .background { if !name.isEmpty { ConversationReader(name: name, model: model).id(name) } }
        .onChange(of: name, initial: true) { model.open(name, messages: name.isEmpty ? nil : Feeds.conversation(name).value?.messages) }
    }
}

/// Reads the open conversation and marks what is on screen as read.
private struct ConversationReader: View {
    let name: String, model: ConversationModel
    @Local private var marking = false

    var body: some View {
        let feed = Feeds.conversation(name)
        Color.clear
            .following(feed)
            .onChange(of: feed.value?.messages, initial: true) { if model.peer == name { model.update(feed.value?.messages) } }
            .onChange(of: model.peer, initial: true) { if model.peer == name { model.update(feed.value?.messages) } }
            .onChange(of: feed.updated) { markRead(feed) }
            .onChange(of: model.unreadShown) { markRead(feed) }
            .accessibilityHidden(true)
    }
    private func markRead(_ feed: Feed<MailThread>) {
        guard !marking, Changes.shared.visible, model.peer == name, model.view == .chat else { return }
        let ids = model.unreadShown
        guard !ids.isEmpty else { return }
        marking = true
        Task {
            _ = try? await API.post("/api/mail/read", ["ids": JSON(ids)])
            await feed.refresh()
            await Feeds.mail.refresh()
            marking = false
        }
    }
}
