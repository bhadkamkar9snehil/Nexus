import AppKit
import SwiftUI

/// Make a code on one computer and enter it on the other.
struct PairSheet: View {
    @Environment(\.dismiss) private var dismiss
    private let peers = Feeds.peers
    @Local private var action = Action()
    @Local private var code: (text: String, minutes: Int?)?
    @Local private var entered = ""
    @Local private var autoReply = false
    @Local private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Pair a computer").font(.headline).accessibilityAddTraits(.isHeader)
                SettingsNote("Make a code on one computer and enter it on the other")
            }
            if let code {
                HStack(spacing: 8) {
                    Text(code.text).font(.body.monospaced()).textSelection(.enabled).lineLimit(3).accessibilityLabel("Pairing code " + code.text)
                    Button(copied ? "Code copied" : "Copy code", systemImage: copied ? "checkmark" : "doc.on.doc") { copy(code.text) }
                        .labelStyle(.iconOnly).buttonStyle(.borderless).help(copied ? "Code copied" : "Copy code")
                }
                if let minutes = code.minutes { SettingsNote("Valid for \(minutes) min") }
            } else {
                Button("Make a code") { makeCode() }.disabled(action.busy)
            }
            Divider()
            HStack {
                TextField("Code from the other computer", text: $entered).labelsHidden().textFieldStyle(.roundedBorder).onSubmit { pair() }
                    .accessibilityLabel("Code from the other computer")
                Button("Pair") { pair() }.disabled(action.busy || blank).keyboardShortcut(.defaultAction)
            }
            Toggle("Agents here answer its messages", isOn: $autoReply).toggleStyle(.switch)
            ActionNote(action: action)
            HStack { Spacer(); Button("Close") { dismiss() }.keyboardShortcut(.cancelAction) }
        }
        .padding(20).frame(width: 440)
    }
    private var blank: Bool { entered.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        copied = true
    }
    private func makeCode() {
        action.run {
            let answer = try await API.post("/api/peers/code", ["autoReply": .bool(autoReply)])
            guard let text = answer["code"].string else { throw NexusError("Nexus sent an answer this app does not understand.") }
            code = (text, answer["expiresInMinutes"].int)
            copied = false
            await peers.refresh()
        }
    }
    private func pair() {
        guard !blank else { return }
        action.run("Computer paired") {
            try await API.post("/api/peers/pair", ["code": .string(entered), "autoReply": .bool(autoReply)])
            await peers.refresh()
            dismiss()
        }
    }
}
