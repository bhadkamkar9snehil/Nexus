// The computers, and under the open one its threads grouped by project.
import SwiftUI

private enum ConversationPick: Hashable { case peer(String), thread(String) }

struct ConversationList: View {
    let peers: [Peer], summaries: [String: ThreadSummary], active: String
    let model: ConversationModel
    let open: (String) -> Void
    @Local private var query = ""
    @Local private var creating = false

    var body: some View {
        let search = query.trimmingCharacters(in: .whitespaces).lowercased()
        let visible = peers.filter { search.isEmpty || $0.name.lowercased().contains(search) || summaries[$0.name]?.latest?.preview.lowercased().contains(search) == true }
        VStack(spacing: 0) {
            if peers.count > 5 {
                TextField("Search", text: $query).textFieldStyle(.roundedBorder).accessibilityLabel("Search conversations").padding(8)
            }
            List(selection: selection) {
                ForEach(visible) { peer in
                    PeerRow(peer: peer, summary: summaries[peer.name]).tag(ConversationPick.peer(peer.name)).listRowSeparator(.hidden)
                    if peer.name == active && peer.paired { threads }
                }
                if visible.isEmpty { Text("No match").foregroundStyle(.secondary) }
            }
            .listStyle(.inset)
            .scrollContentBackground(.hidden)
            .accessibilityLabel("Conversations")
        }
        .background(Color(nsColor: .underPageBackgroundColor).opacity(0.45))
        .onChange(of: active) { creating = false }
    }

    private var selection: Binding<ConversationPick?> {
        Binding(get: { model.thread.isEmpty ? .peer(active) : .thread(model.thread) }, set: { pick in
            switch pick {
            case .peer(let name): model.thread = ""; model.traced = ""; if name != active { open(name) }
            case .thread(let key): model.thread = key; model.traced = ""
            case nil: break
            }
        })
    }

    @ViewBuilder private var threads: some View {
        let list = model.threads
        if list.count > 1 {
            ForEach(Array(list.enumerated()), id: \.element.key) { index, thread in
                VStack(alignment: .leading, spacing: 3) {
                    if (thread.project ?? "") != (index > 0 ? list[index - 1].project ?? "" : "") {
                        Text(thread.project ?? "No project").font(.caption).foregroundStyle(.secondary).lineLimit(1).help(thread.project ?? "")
                    }
                    HStack {
                        Text(thread.label).lineLimit(1)
                        Spacer(minLength: 4)
                        if thread.unread > 0 { UnreadMark(count: thread.unread) }
                    }
                }
                .padding(.leading, 14)
                .help([thread.preview, thread.agents.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " | "))
                .tag(ConversationPick.thread(thread.key))
                .listRowSeparator(.hidden)
            }
        }
        if creating {
            NewThreadForm(projects: Array(Set(list.compactMap(\.project))).sorted()) { label, project in
                model.create(label, project: project); creating = false
            } cancel: { creating = false }
            .padding(.leading, 14).listRowSeparator(.hidden)
        } else {
            Button("New thread", systemImage: "plus") { creating = true }.buttonStyle(.plain).foregroundStyle(.secondary).padding(.leading, 14).listRowSeparator(.hidden)
        }
    }
}

struct UnreadMark: View {
    let count: Int
    var body: some View {
        Text("\(count)").font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 1)
            .background(Color.accentColor, in: .capsule).accessibilityLabel("\(count) unread")
    }
}

private struct PeerRow: View {
    let peer: Peer, summary: ThreadSummary?
    var body: some View {
        let preview = summary?.latest.map { ($0.box == "out" ? "You: " : "") + $0.preview.prefix(120).replacingOccurrences(of: "\n", with: " ") } ?? "No messages"
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Circle().fill(peer.enabled && peer.online == true ? Color.green : Color.secondary.opacity(0.45)).frame(width: 7, height: 7)
                    .help(peer.status).accessibilityLabel(peer.status)
                Text(peer.name).fontWeight(.semibold).lineLimit(1)
                Spacer(minLength: 4)
                if let unread = summary?.unread, unread > 0 { UnreadMark(count: unread) }
            }
            Text(preview).font(.callout).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(.vertical, 2)
        .help(peer.name)
        .accessibilityElement(children: .combine)
    }
}

/// A new thread needs a project and a topic.
private struct NewThreadForm: View {
    let projects: [String]
    let create: (String, String) -> Void, cancel: () -> Void
    @Local private var label = ""
    @Local private var project = ""
    @Local private var adding = ""
    @FocusState private var focused: Bool
    private static let other = "\u{1}new"

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Picker("Project", selection: $project) {
                Text("Choose a project").tag("")
                ForEach(projects, id: \.self) { Text($0).tag($0) }
                Divider()
                Text("Add project…").tag(Self.other)
            }
            if project == Self.other {
                TextField("Add project", text: $adding).textFieldStyle(.roundedBorder).onChange(of: adding) { adding = adding.limited(to: 40) }.onSubmit(submit)
            }
            TextField("Topic, e.g. Auth fix", text: $label).textFieldStyle(.roundedBorder).focused($focused)
                .onChange(of: label) { label = label.limited(to: 120) }.onSubmit(submit).accessibilityLabel("New thread name")
            HStack {
                Spacer()
                Button("Cancel", action: cancel)
                Button("Create", action: submit).disabled(clean == nil)
            }.controlSize(.small)
        }
        .onExitCommand(perform: cancel)
        .onAppear { focused = true }
    }
    private var clean: (String, String)? {
        let topic = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let place = project == Self.other ? adding.trimmingCharacters(in: .whitespacesAndNewlines) : project
        return topic.isEmpty || place.isEmpty ? nil : (topic, place)
    }
    private func submit() { if let clean { create(clean.0, clean.1) } }
}

extension String {
    /// At most this many characters as the service counts them (UTF-16), never half a character.
    func limited(to count: Int) -> String {
        guard utf16.count > count else { return self }
        var out = "", used = 0
        for character in self {
            used += character.utf16.count
            if used > count { break }
            out.append(character)
        }
        return out
    }
}
