// The composer: one box, then one row with attach, formatting, subject, preview, agent and Send.
import SwiftUI

struct Composer: View {
    let peer: Peer
    let model: ConversationModel
    let sent: @MainActor () async -> Void
    @Local private var commands = ComposerCommands()
    @Local private var formatting = false
    @Local private var choosing = false
    @Local private var dropping = false
    private static let multiple = "\u{1}several"

    var body: some View {
        @Bindable var draft = ComposerDraft.of(peer.name)
        let locked = !peer.reachable || draft.sending
        let needsTarget = peer.mayTarget && draft.several && draft.targets.isEmpty
        VStack(alignment: .leading, spacing: 6) {
            if !peer.reachable {
                Text(peer.enabled ? "Messaging is turned off for this computer in Devices." : "This computer is turned off in Devices.").font(.callout).foregroundStyle(.secondary)
            }
            if !draft.error.isEmpty { Text(draft.error).font(.callout).foregroundStyle(Color.dangerText).textSelection(.enabled).accessibilityAddTraits(.updatesFrequently) }
            if draft.titled {
                TextField("Subject", text: $draft.subject).textFieldStyle(.roundedBorder).disabled(locked).accessibilityLabel("Subject")
                    .onChange(of: draft.subject) { draft.subject = draft.subject.limited(to: 200) }
            }
            if peer.mayTarget && draft.several { recipients(draft) }
            VStack(alignment: .leading, spacing: 4) {
                if !draft.attachments.isEmpty { tray(draft) }
                if draft.preview {
                    ScrollView { RichText(draft.previewText).padding(8) }.frame(height: 160).accessibilityLabel("Message preview")
                } else {
                    ZStack(alignment: .topLeading) {
                        ComposerText(text: $draft.body, enabled: !locked, commands: commands, send: { send(draft) }, attach: { draft.attach($0) },
                                     cut: { draft.error = "The message box holds 65,536 characters; the rest was not added." })
                        if draft.body.isEmpty { Text("Write a message, paste an image, or drop media…").foregroundStyle(.tertiary).padding(.leading, 8).padding(.top, 6).allowsHitTesting(false).lineLimit(1) }
                    }
                }
                row(draft, locked: locked, needsTarget: needsTarget)
            }
            .padding(6)
            .background(Color(nsColor: .textBackgroundColor), in: .rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(dropping ? Color.accentColor : Color.primary.opacity(0.15), lineWidth: dropping ? 2 : 1))
            .dropDestination(for: URL.self) { urls, _ in
                let files = urls.filter(\.isFileURL)
                guard !locked, !files.isEmpty else { return false }
                draft.attach(files.map { .file($0) })
                return true
            } isTargeted: { dropping = $0 && !locked }
        }
        .padding(10)
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { draft.attach(urls.map { .file($0) }) }
            if case .failure(let error) = result { draft.error = error.localizedDescription }
        }
        // The agent filter of the conversation also picks who the next message goes to.
        .onChange(of: model.filter.agent) { draft.targets = model.filter.agent.isEmpty ? [] : [model.filter.agent]; draft.several = false }
    }

    private func send(_ draft: ComposerDraft) {
        draft.send(to: peer, thread: model.selectedThread, done: sent)
    }

    private var agents: [String] { (Feeds.fleet.value?.agents ?? []).filter { $0.peer == peer.name && $0.enabled }.map(\.id) }

    private func recipients(_ draft: ComposerDraft) -> some View {
        MessageFlow(spacing: 12) {
            ForEach(Array(Set(agents + draft.targets)).sorted(), id: \.self) { agent in
                Toggle(agent, isOn: Binding(get: { draft.targets.contains(agent) }, set: { on in
                    draft.targets = on ? (draft.targets + [agent]).sorted() : draft.targets.filter { $0 != agent }
                })).toggleStyle(.checkbox).lineLimit(1)
            }
        }
        .disabled(draft.sending)
    }

    private func tray(_ draft: ComposerDraft) -> some View {
        MessageFlow(spacing: 8) {
            ForEach(draft.attachments) { item in
                HStack(spacing: 6) {
                    if item.kind == .image, let data = Data(base64Encoded: String(item.dataUrl.drop { $0 != "," }.dropFirst())), let image = NSImage(data: data) {
                        Image(nsImage: image).resizable().scaledToFill().frame(width: 28, height: 28).clipShape(.rect(cornerRadius: 4)).accessibilityHidden(true)
                    } else {
                        Image(systemName: item.kind == .audio ? "waveform" : item.kind == .video ? "film" : "doc").foregroundStyle(.secondary).accessibilityHidden(true)
                    }
                    Text(item.name).font(.callout).lineLimit(1).truncationMode(.middle).frame(maxWidth: 180).fixedSize(horizontal: false, vertical: true).help(item.name)
                    Button("Remove \(item.name)", systemImage: "xmark.circle.fill") { draft.remove(item.id) }.labelStyle(.iconOnly).buttonStyle(.borderless).disabled(draft.sending)
                }
                .padding(.horizontal, 8).padding(.vertical, 4).background(Color.group, in: .rect(cornerRadius: 8))
            }
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Attached media")
    }

    private func row(_ draft: ComposerDraft, locked: Bool, needsTarget: Bool) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { tools(draft, locked); Spacer(minLength: 4); address(draft, locked, needsTarget) }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) { tools(draft, locked); Spacer(minLength: 0) }
                HStack(spacing: 8) { Spacer(minLength: 0); address(draft, locked, needsTarget) }
            }
        }
    }

    private func tools(_ draft: ComposerDraft, _ locked: Bool) -> some View {
        HStack(spacing: 8) {
            Button("Attach files", systemImage: "paperclip") { choosing = true }.labelStyle(.iconOnly).help("Attach images or files").disabled(locked)
            Toggle(isOn: $formatting) { Label("Formatting", systemImage: "textformat") }.toggleStyle(.button).labelStyle(.iconOnly).help("Formatting").disabled(locked || draft.preview)
            if formatting && !draft.preview {
                HStack(spacing: 4) {
                    style("Bold", "bold", "**", "**", "bold text")
                    style("Italic", "italic", "*", "*", "italic text")
                    style("Inline code", "chevron.left.forwardslash.chevron.right", "`", "`", "code")
                    style("Code block", "curlybraces.square", "\n```\n", "\n```\n", "code")
                    style("Bullet list", "list.bullet", "\n- ", "", "list item")
                    style("Link", "link", "[", "](https://)", "link text")
                }.disabled(locked).accessibilityElement(children: .contain).accessibilityLabel("Text style")
            }
            Toggle("Subject", isOn: Binding(get: { draft.titled }, set: { draft.titled = $0; draft.subject = "" })).toggleStyle(.button).disabled(locked)
            if draft.hasContent || draft.preview {
                Toggle("Preview", isOn: Binding(get: { draft.preview }, set: { draft.preview = $0 })).toggleStyle(.button)
            }
        }
        .buttonStyle(.borderless).fixedSize()
    }
    private func style(_ title: String, _ symbol: String, _ before: String, _ after: String, _ placeholder: String) -> some View {
        Button(title, systemImage: symbol) { commands.format(before, after, placeholder) }.labelStyle(.iconOnly).help(title)
    }

    private func address(_ draft: ComposerDraft, _ locked: Bool, _ needsTarget: Bool) -> some View {
        HStack(spacing: 8) {
            if peer.mayTarget {
                let choices = Array(Set(agents + draft.targets)).sorted()
                Picker("Send to agent", selection: Binding(get: { draft.several ? Self.multiple : draft.targets.first ?? "" }, set: { choice in
                    draft.several = choice == Self.multiple
                    draft.targets = choice.isEmpty || choice == Self.multiple ? [] : [choice]
                })) {
                    Text("Any agent").tag("")
                    ForEach(choices, id: \.self) { Text($0).tag($0) }
                    if choices.count > 1 || draft.several { Text("Several agents").tag(Self.multiple) }
                }
                .labelsHidden().frame(maxWidth: 170).disabled(locked)
            }
            Button(draft.sending ? "Sending…" : "Send") { send(draft) }
                .buttonStyle(.borderedProminent).disabled(locked || !draft.hasContent || needsTarget).help("Send (⌘Return)")
        }
    }
}
