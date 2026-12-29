// The open conversation: its threads, its filter and the messages on screen, worked out once for each change.
import SwiftUI

enum ConversationView: String, CaseIterable {
    case chat = "Messages", calls = "Calls", graph = "Call graph", evidence = "Evidence"
}
/// One message on screen, with what stands around it.
struct ConversationRow: Identifiable {
    var message: MailMessage, presented: PresentedMessage
    /// The first of its day.
    var day: String?
    var grouped: Bool
    var id: String { message.id }
}

@MainActor @Observable final class ConversationModel {
    private(set) var peer = ""
    var thread = "" { didSet { if thread != oldValue { derive() } } }
    var filter = MessageFilter() { didSet { if filter != oldValue { derive() } } }
    var saved = Set<String>() { didSet { if saved != oldValue { derive() } } }
    var view = ConversationView.chat
    /// The calls of only this message.
    var traced = ""
    var filtering = false
    private(set) var messages: [MailMessage]?
    private(set) var threads: [ConversationThread] = []
    private(set) var rows: [ConversationRow] = []
    private(set) var inThread: [MailMessage] = []
    private(set) var total = 0
    @ObservationIgnored private var presented: [String: PresentedMessage] = [:]
    @ObservationIgnored private var known: [String: Int] = [:]
    @ObservationIgnored private var places: [String: (key: String, label: String, project: String?)] = [:]
    @ObservationIgnored private var drafts: [ConversationThread] = []

    var selectedThread: ConversationThread? { threads.first { $0.key == thread } }
    func presentation(_ message: MailMessage) -> PresentedMessage { presented[message.id] ?? PresentedMessage(message) }

    /// Another computer: nothing of the last one stays.
    func open(_ name: String, messages: [MailMessage]?) {
        guard name != peer else { return }
        peer = name
        presented = [:]; known = [:]; places = [:]; drafts = []; self.messages = nil
        thread = ""; filter = MessageFilter(); view = .chat; traced = ""
        update(messages)
    }
    func update(_ new: [MailMessage]?) {
        messages = new
        for message in new ?? [] {
            let version = message.hashValue
            if known[message.id] == version { continue }
            known[message.id] = version
            let shown = PresentedMessage(message)
            presented[message.id] = shown
            places[message.id] = ConversationThread.place(of: message, shown)
        }
        derive()
    }
    func create(_ label: String, project: String) {
        let key = "t:\(project.lowercased())/\(label.lowercased())"
        if !threads.contains(where: { $0.key == key }) {
            drafts.insert(ConversationThread(key: key, label: label, project: project, latestAt: Date.now.timeIntervalSince1970 * 1000, preview: "New thread"), at: 0)
        }
        thread = key
        view = .chat
        derive()
    }

    private func derive() {
        let all = messages ?? []
        total = all.count
        threads = ConversationThread.build(all, keys: places, presented: presented, drafts: drafts)
        inThread = thread.isEmpty ? all : all.filter { places[$0.id]?.key == thread }
        var shown = inThread.filter { filter.matches($0, presented[$0.id]!, saved: saved) }
        // A pipeline or merge request is one line: its newest state. The filters show every update.
        if filter.scope == .all && filter.query.trimmingCharacters(in: .whitespaces).isEmpty {
            var newest: [String: String] = [:]
            for message in shown { if let about = presented[message.id]?.event?.about { newest[about] = message.id } }
            shown = shown.filter { message in presented[message.id]?.event?.about.map { newest[$0] == message.id } ?? true }
        }
        var previous: (MailMessage, PresentedMessage)?
        let calendar = Calendar.current
        rows = shown.map { message in
            let own = presented[message.id]!
            let newDay = previous.map { !calendar.isDate(Words.date($0.0.at), inSameDayAs: Words.date(message.at)) } ?? true
            let grouped = previous.map { before, was in
                !newDay && !was.important && !own.important && was.event == nil && own.event == nil && (before.subject ?? "").isEmpty && (message.subject ?? "").isEmpty
                    && before.box == message.box && before.fromAgent == message.fromAgent && before.targetAgent == message.targetAgent && before.kind == message.kind && message.at - before.at < 120_000
            } ?? false
            previous = (message, own)
            return ConversationRow(message: message, presented: own, day: newDay ? Words.date(message.at).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year()) : nil, grouped: grouped)
        }
    }

    /// Unread messages that are on screen now.
    var unreadShown: [String] {
        inThread.filter { $0.unread && filter.matches($0, presented[$0.id]!, saved: saved) }.map(\.id)
    }
    /// The messages the calls belong to.
    var tracedMessages: [MailMessage] { rows.map(\.message).filter { traced.isEmpty || $0.id == traced } }
    func runs(_ all: [Run]) -> [Run] {
        let wanted = tracedMessages
        let found = relatedRuns(all, tasks: Set(wanted.flatMap { [$0.task?.id, $0.result?.id].compactMap { $0 } }), messages: Set(wanted.compactMap(\.messageId)))
        // Calls of the same trace as a message belong to it too.
        let traces = Set(wanted.compactMap(\.trace)), taken = Set(found.map(\.id))
        return found + all.filter { !taken.contains($0.id) && $0.traceId.map(traces.contains) == true }
    }
}
