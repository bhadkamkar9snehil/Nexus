// The computers in a row, then the topics of the open one and the filter of its messages.
import SwiftUI

struct ConversationBar: View {
    let peers: [Peer], summaries: [String: ThreadSummary], active: String
    let model: ConversationModel
    let open: (String) -> Void
    @Local private var creating = false

    var body: some View {
        HStack(spacing: 8) {
            ScrollViewReader { row in
                ScrollView(.horizontal) {
                    HStack(spacing: 4) { ForEach(peers) { peer in computer(peer).id(peer.name) } }.padding(.vertical, 7)
                }
                .scrollIndicators(.never)
                .onChange(of: active, initial: true) { row.scrollTo(active) }
            }
            .accessibilityElement(children: .contain).accessibilityLabel("Conversations")
            topics
            Toggle(isOn: Binding(get: { model.filtering || model.filter.narrowed }, set: { _ in model.filtering.toggle() })) {
                Label("Filter messages", systemImage: "line.3.horizontal.decrease")
            }.toggleStyle(.button).labelStyle(.iconOnly).help("Filter messages")
        }
        .padding(.horizontal, 14).background(.bar)
        .onChange(of: active) { creating = false }
    }

    private func computer(_ peer: Peer) -> some View {
        let unread = summaries[peer.name]?.unread ?? 0, chosen = peer.name == active
        return Button { model.thread = ""; if !chosen { open(peer.name) } } label: {
            HStack(spacing: 6) {
                Circle().fill(peer.enabled && peer.online == true ? Color.green : Color.secondary.opacity(0.45)).frame(width: 7, height: 7).accessibilityHidden(true)
                Text(peer.label).fontWeight(chosen ? .semibold : .regular).lineLimit(1).frame(maxWidth: 200).fixedSize(horizontal: true, vertical: false)
                if unread > 0 { UnreadMark(count: unread) }
            }
            .padding(.horizontal, 10).padding(.vertical, 5).background(chosen ? Color.accentColor.opacity(0.16) : .clear, in: .rect(cornerRadius: 7)).contentShape(.rect)
        }
        .buttonStyle(.plain).help(peer.label + ", " + peer.status)
        .accessibilityLabel("\(peer.label), \(peer.status)" + (unread > 0 ? ", \(unread) unread" : "")).accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private var topics: some View {
        let list = model.threads, waiting = list.filter { $0.key != model.thread }.reduce(0) { $0 + $1.unread }
        let projects = list.reduce(into: [String]()) { if $0.last != ($1.project ?? "") { $0.append($1.project ?? "") } }
        return Menu {
            Picker("Topic", selection: Binding(get: { model.thread }, set: { model.thread = $0 })) {
                Text("All topics").tag("")
                ForEach(projects, id: \.self) { project in
                    Section(project.isEmpty ? "No project" : project) {
                        ForEach(list.filter { ($0.project ?? "") == project }) { Text($0.label + ($0.unread > 0 ? " (\($0.unread))" : "")).tag($0.key) }
                    }
                }
            }.pickerStyle(.inline).labelsHidden()
            Divider()
            Button("New topic…") { creating = true }
        } label: { Text((model.selectedThread?.label ?? "All topics").limited(to: 32) + (waiting > 0 && !model.thread.isEmpty ? " •" : "")) }
        .fixedSize().help("Topic").disabled(active.isEmpty)
        .popover(isPresented: $creating, arrowEdge: .bottom) {
            NewThreadForm(projects: Array(Set(list.compactMap(\.project))).sorted()) { label, project in model.create(label, project: project); creating = false } cancel: { creating = false }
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
        .padding(14).frame(width: 300)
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
