// What stands inside a message: its text or GitLab event, and a delivery that did not finish.
import SwiftUI

enum MessageTone {
    static func color(_ tone: PresentedMessage.Tone) -> Color {
        switch tone { case .danger: .red; case .warning: .orange; case .success: .green; case .neutral: .secondary }
    }
    static func words(_ tone: PresentedMessage.Tone) -> Color {
        switch tone { case .danger: .dangerText; case .warning: .warningText; default: .secondary }
    }
}
/// A dot and words; only a warning or a fault colours the words.
private struct ToneLabel: View {
    let text: String, tone: PresentedMessage.Tone
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(MessageTone.color(tone)).frame(width: 6, height: 6).accessibilityHidden(true)
            Text(Words.plain(text)).foregroundStyle(MessageTone.words(tone))
        }.font(.callout.weight(.medium)).lineLimit(1).fixedSize()
    }
}

struct MessageContent: View {
    let message: MailMessage, presented: PresentedMessage
    var body: some View {
        if let event = presented.event { GitEventBody(event: event, title: presented.title ?? "GitLab event", tone: presented.tone) }
        else { RichText(message.body) }
    }
}

private struct GitEventBody: View {
    let event: GitLabEvent, title: String, tone: PresentedMessage.Tone
    @Local private var open = false

    var body: some View {
        let facts = [event.project, event.sha.isEmpty ? "" : "commit " + event.sha.prefix(8), event.kind == "release" ? "" : event.tag].filter { !$0.isEmpty }
        let failed = event.jobs.filter { $0.status == "failed" }, passed = event.jobs.filter { $0.status == "success" }.count
        VStack(alignment: .leading, spacing: 3) {
            MessageFlow(spacing: 8) {
                Text(event.shortTitle(title)).font(.callout.weight(.medium)).textSelection(.enabled)
                if !event.status.isEmpty { ToneLabel(text: Words.plain(event.status), tone: tone) }
            }
            Text(facts.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            if !failed.isEmpty { Text("Failed jobs: " + failed.map(\.name).joined(separator: ", ")).font(.caption).foregroundStyle(Color.dangerText) }
            if event.jobs.count > 1 {
                DisclosureGroup("\(passed) of \(event.jobs.count) jobs passed", isExpanded: $open) {
                    if open {
                        ScrollView {
                            LazyVStack(spacing: 3) {
                                ForEach(Array(event.jobs.enumerated()), id: \.offset) { _, job in
                                    HStack {
                                        Text(job.name).lineLimit(1).help(job.name)
                                        Spacer()
                                        Text(Words.plain(job.status)).foregroundStyle(job.status == "failed" ? Color.dangerText : Color.secondary)
                                    }
                                }
                            }.padding(.vertical, 4)
                        }.frame(height: min(180, CGFloat(event.jobs.count) * 18 + 8))
                    }
                }.font(.caption)
            }
        }
    }
}

struct DeliveryProblem: View {
    let message: MailMessage, tone: PresentedMessage.Tone
    let changed: () async -> Void
    @Local private var action = Action()

    var body: some View {
        let queued = message.deliveryState == "queued"
        let words = MailWords.delivery(message)
        VStack(alignment: .leading, spacing: 3) {
            MessageFlow(spacing: 10) {
                ToneLabel(text: words.isEmpty ? "Delivery issue" : words, tone: tone)
                if (message.attempts ?? 0) > 1 { Text("Tried \(message.attempts!) times") }
                if queued, let next = message.nextAttemptAt { Text("Next try \(Words.time(next))") }
                if queued {
                    Button("Cancel delivery") {
                        action.run { try await API.post("/api/mail/cancel", ["id": .string(message.id)]); await changed() }
                    }.buttonStyle(.link).disabled(action.busy)
                }
            }
            if let error = message.lastError, !error.isEmpty { Text(error).textSelection(.enabled) }
            ActionNote(action: action)
        }
        .font(.caption)
    }
}
