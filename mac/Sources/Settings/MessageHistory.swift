import SwiftUI

private struct MailboxAnswer: Decodable, Sendable {
    struct Settings: Decodable, Equatable, Sendable { var retentionDays: Int, maxMessages: Int }
    struct Stats: Decodable, Sendable { var totalMessages: Double?, fileBytes: Double?, oldestAt: Double? }
    var settings: Settings?, stats: Stats?, pruned: Int?
}

private func wholeNumber(_ text: String, _ range: ClosedRange<Int>) -> Bool {
    Int(text.trimmingCharacters(in: .whitespaces)).map(range.contains) ?? false
}
private func removed(_ count: Int?) -> String { (count ?? 0) > 0 ? " \(Words.number(Double(count ?? 0))) old messages removed." : "" }

/// How long messages are kept, and how many a conversation shows.
struct MessageHistorySection: View {
    @Local private var days = ""
    @Local private var most = ""
    @Local private var saved: MailboxAnswer.Settings?
    @Local private var stats: MailboxAnswer.Stats?
    @Local private var action = Action()

    var body: some View {
        let daysOk = wholeNumber(days, 0...3650), mostOk = wholeNumber(most, 50...2000)
        let dirty = saved.map { days != String($0.retentionDays) || most != String($0.maxMessages) } ?? false
        Section {
            field("Keep for days (0 keeps all)", $days, invalid: saved != nil && !daysOk)
            field("Show per conversation (50 to 2000)", $most, invalid: saved != nil && !mostOk)
            if dirty {
                HStack {
                    Button("Save") { save() }.disabled(action.busy || !daysOk || !mostOk).keyboardShortcut(.defaultAction)
                    Button("Discard") { show(MailboxAnswer(settings: saved)) }.disabled(action.busy).buttonStyle(.borderless)
                }
            } else if let saved, saved.retentionDays > 0 {
                Button("Remove old messages now") { compact() }.disabled(action.busy)
            }
            if saved == nil && !action.busy { Button("Try again") { load() } }
            ActionNote(action: action)
        } header: {
            HStack { Text("Message history"); Spacer(); Text(summary).font(.callout).foregroundStyle(.secondary).fontWeight(.regular) }
        }
        .task { load() }
    }
    private func field(_ label: String, _ text: Binding<String>, invalid: Bool) -> some View {
        LabeledContent(label) {
            HStack {
                if invalid { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Color.dangerText).accessibilityLabel("Not a valid number") }
                TextField(label, text: text).labelsHidden().multilineTextAlignment(.trailing).frame(width: 90).textFieldStyle(.roundedBorder)
            }
        }.disabled(action.busy || saved == nil)
    }
    private var summary: String {
        guard let stats, let total = stats.totalMessages else { return "" }
        var text = "\(Words.number(total)) messages, \(Words.size(stats.fileBytes ?? 0))"
        if let oldest = stats.oldestAt { text += ", since " + Words.date(oldest).formatted(.dateTime.day().month(.abbreviated).year()) }
        return text
    }
    private func show(_ answer: MailboxAnswer) {
        if let settings = answer.settings {
            saved = settings
            days = String(settings.retentionDays)
            most = String(settings.maxMessages)
        }
        if let stats = answer.stats { self.stats = stats }
    }
    private func load() { action.run { show(try await API.get("/api/mail/settings")) } }
    private func save() {
        guard let days = Int(days.trimmingCharacters(in: .whitespaces)), let most = Int(most.trimmingCharacters(in: .whitespaces)) else { return }
        action.run {
            let answer = try await API.post("/api/mail/settings", ["retentionDays": .init(days), "maxMessages": .init(most)]).decoded(as: MailboxAnswer.self)
            show(answer)
            action.note = "Saved." + removed(answer.pruned)
        }
    }
    private func compact() {
        action.run {
            let answer = try await API.post("/api/mail/compact").decoded(as: MailboxAnswer.self)
            show(MailboxAnswer(stats: answer.stats))
            let note = removed(answer.pruned).trimmingCharacters(in: .whitespaces)
            action.note = note.isEmpty ? "Nothing old to remove." : note
        }
    }
}
