// What Send sends. The same parts, limits and request bodies as monitor-ui/composer-editor.tsx and inbox.tsx.
import AppKit
import Foundation

struct MediaAttachment: Identifiable, Hashable, Sendable {
    enum Kind: Sendable { case image, audio, video, file }
    var id: String, name: String, mime: String, size: Int, dataUrl: String, kind: Kind

    static let limit = 85_000

    static func kind(of mime: String) -> Kind {
        if ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(mime) { return .image }
        if ["audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg", "audio/webm", "audio/aac", "audio/mp4"].contains(mime) { return .audio }
        if ["video/mp4", "video/webm", "video/ogg"].contains(mime) { return .video }
        return .file
    }
    /// How the attachment travels: a picture or a link that holds the whole file.
    var markdown: String {
        let safe = String(String.UnicodeScalarView(name.unicodeScalars.map { "[]()\r\n".unicodeScalars.contains($0) ? "_" : $0 }))
        return kind == .image ? "![\(safe)](\(dataUrl))" : "[Media: \(safe) (\(mime))](\(dataUrl))"
    }
}

struct OutgoingPart: Hashable, Sendable { var id: String, body: String }

/// One message to one recipient. `subject`, `thread` and `project` are left out when there are none.
struct OutgoingMessage: Hashable, Sendable {
    var part: String, to: String, body: String, subject: String?, thread: String?, project: String?
    func request(key: String) -> JSON {
        var out: [String: JSON] = ["to": .string(to), "body": .string(body), "requestKey": .string(key)]
        if let subject { out["subject"] = .string(subject) }
        if let thread { out["thread"] = .string(thread) }
        if let project { out["project"] = .string(project) }
        return .object(out)
    }
}

enum Outgoing {
    static let bodyLimit = 128 * 1024

    /// The same characters that JavaScript's `trim` removes.
    static func trimmed(_ text: String) -> String {
        let space = CharacterSet(charactersIn: "\t\n\u{B}\u{C}\r \u{A0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")
        var scalars = Substring(text).unicodeScalars
        while let first = scalars.first, space.contains(first) { scalars.removeFirst() }
        while let last = scalars.last, space.contains(last) { scalars.removeLast() }
        return String(Substring(scalars))
    }

    /// Text and each file travel as separate messages, so a failing file never blocks the text.
    static func parts(_ body: String, _ attachments: [MediaAttachment]) throws -> [OutgoingPart] {
        let text = trimmed(body)
        let parts = (text.isEmpty ? [] : [OutgoingPart(id: "text", body: text)]) + attachments.map { OutgoingPart(id: $0.id, body: $0.markdown) }
        for part in parts where part.body.utf16.count > bodyLimit {
            throw NexusError((part.id == "text" ? "Text" : "An attachment") + " exceeds 128 KiB. Shorten it or send the file with nexus_transfer_file.")
        }
        return parts
    }

    /// Every part for every recipient. Only the text carries the subject.
    static func messages(to recipients: [String], parts: [OutgoingPart], subject: String, thread: ConversationThread?) -> [OutgoingMessage] {
        let subject = trimmed(subject)
        return recipients.flatMap { to in
            parts.map { part in
                OutgoingMessage(part: part.id, to: to, body: part.body, subject: part.id == "text" && !subject.isEmpty ? subject : nil,
                                thread: thread.flatMap { $0.key == "general" ? nil : $0.label }, project: thread?.project)
            }
        }
    }
}

/// What is being written to one computer. It stays while other conversations and pages are open.
@MainActor @Observable final class ComposerDraft {
    var subject = ""
    var body = ""
    var titled = false
    var preview = false
    var targets: [String] = []
    var several = false
    private(set) var attachments: [MediaAttachment] = []
    private(set) var sending = false
    var error = ""
    /// Said for VoiceOver when an attachment comes or goes.
    private(set) var notice = ""
    /// One request key per exact message, so a retry resends only what failed and an edited message is never taken for the old one.
    @ObservationIgnored private var intents: [OutgoingMessage: (key: String, accepted: Bool)] = [:]

    private static var all: [String: ComposerDraft] = [:]
    static func of(_ peer: String) -> ComposerDraft {
        if let known = all[peer] { return known }
        let draft = ComposerDraft()
        all[peer] = draft
        return draft
    }

    var hasContent: Bool { !Outgoing.trimmed(body).isEmpty || !attachments.isEmpty }
    var previewText: String {
        let text = ([Outgoing.trimmed(body)] + attachments.map(\.markdown)).filter { !$0.isEmpty }.joined(separator: "\n\n")
        return text.isEmpty ? "_Nothing to preview_" : text
    }

    func attach(_ sources: [AttachmentSource]) {
        error = ""
        Task {
            var added: [String] = []
            for source in sources {
                do {
                    let item = try await AttachmentReader.prepare(source)
                    attachments.append(item); added.append(item.name)
                } catch { self.error = error.localizedDescription }
            }
            if !added.isEmpty { announce("Attached " + added.joined(separator: ", ")) }
        }
    }
    func remove(_ id: String) {
        attachments.removeAll { $0.id == id }
        announce("Attachment removed")
    }
    private func announce(_ words: String) {
        notice = words
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested, userInfo: [.announcement: words, .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }

    func send(to peer: Peer, thread: ConversationThread?, done: @escaping @MainActor () async -> Void) {
        let needsTarget = peer.mayTarget && several && targets.isEmpty
        guard peer.reachable, !sending, hasContent, !needsTarget else { return }
        // Everything is taken now, so that nothing that changes on screen can change where this goes.
        let recipients = peer.mayTarget && !targets.isEmpty ? targets.map { peer.name + "/" + $0 } : [peer.name]
        let written = body, title = subject, files = attachments
        sending = true; error = ""
        Task {
            do {
                let parts = try Outgoing.parts(written, files)
                let messages = Outgoing.messages(to: recipients, parts: parts, subject: title, thread: thread)
                var failed: [String] = []
                for message in messages {
                    let intent = intents[message] ?? (UUID().uuidString.lowercased(), false)
                    intents[message] = intent
                    if intent.accepted { continue }
                    do {
                        try await API.post("/api/mail/send", message.request(key: intent.key))
                        intents[message]?.accepted = true
                    } catch {
                        failed.append("\(message.part == "text" ? "text" : "file") to \(message.to): \(error.localizedDescription)")
                    }
                }
                // What reached everyone leaves the draft, and writing the same words again is then a new message.
                for part in parts where messages.filter({ $0.part == part.id }).allSatisfy({ intents[$0]?.accepted == true }) {
                    if part.id == "text" { body = "" } else { attachments.removeAll { $0.id == part.id } }
                    for message in messages where message.part == part.id { intents[message] = nil }
                }
                if !failed.isEmpty { throw NexusError("Some parts were not sent; text and files are independent. Press Send to retry only those. " + failed.joined(separator: "; ")) }
                intents = [:]
                preview = false
                subject = ""; titled = false
            } catch {
                self.error = error.localizedDescription
            }
            await done()
            sending = false
        }
    }
}
