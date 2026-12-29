// One message as the service keeps it, and how it reads. Same rules as monitor-ui/mail.tsx and message-presentation.tsx.
import Foundation

struct MailMessage: Decodable, Identifiable, Hashable, Sendable {
    struct Task: Decodable, Hashable, Sendable { var id: String?, kind: String?, acceptance: String?, deadline: String?, project: String?, full: Bool?, effort: String? }
    struct Usage: Decodable, Hashable, Sendable { var inputTokens: Double?, outputTokens: Double?, reportedCostUsd: Double? }
    struct Workspace: Decodable, Hashable, Sendable { var head: String?, branch: String?, dirty: Bool? }
    struct Outcome: Decodable, Hashable, Sendable { var id: String?, state: String?, runtime: String?, model: String?, executionMs: Double?, usage: Usage?, workspaceEvidence: Workspace? }

    var id: String, box: String, at: Milliseconds, kind: String, body: String, read: Bool
    var trace: String?, thread: String?, project: String?, subject: String?, hop: Int?
    var task: Task?, result: Outcome?
    var messageId: String?, deliveryState: String?, consumptionState: String?, consumptionEvidence: String?, confirmation: String?
    var attempts: Int?, nextAttemptAt: Milliseconds?, lastError: String?
    var targetAgent: String?, fromAgent: String?, senderProfile: String?

    var outgoing: Bool { box == "out" }
    var unread: Bool { box == "in" && !read }

    private enum Keys: String, CodingKey {
        case id, box, at, kind, body, read, trace, thread, project, subject, hop, task, result, messageId, deliveryState, consumptionState, consumptionEvidence, confirmation, attempts, nextAttemptAt, lastError, targetAgent, fromAgent, senderProfile
    }
    /// One odd field in one record must never blank a whole conversation.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        func read<Value: Decodable>(_ key: Keys) -> Value? { (try? values.decodeIfPresent(Value.self, forKey: key)) ?? nil }
        id = try values.decode(String.self, forKey: .id)
        box = read(.box) ?? "in"; at = read(.at) ?? 0; kind = read(.kind) ?? "chat"; body = read(.body) ?? ""; self.read = read(.read) ?? false
        trace = read(.trace); thread = read(.thread); project = read(.project); subject = read(.subject); hop = read(.hop)
        task = read(.task); result = read(.result)
        messageId = read(.messageId); deliveryState = read(.deliveryState); consumptionState = read(.consumptionState); consumptionEvidence = read(.consumptionEvidence); confirmation = read(.confirmation)
        attempts = read(.attempts); nextAttemptAt = read(.nextAttemptAt); lastError = read(.lastError)
        targetAgent = read(.targetAgent); fromAgent = read(.fromAgent); senderProfile = read(.senderProfile)
    }
}
struct MailThread: Decodable, Sendable { var messages: [MailMessage]? }

struct GitLabEvent: Hashable, Sendable {
    struct Job: Hashable, Sendable { var name: String, status: String }
    var kind: String, project: String, title: String?, status: String, pipelineId: Int?, mrIid: Int?, sha: String, tag: String, jobs: [Job]

    /// A GitLab event travels as mail whose text is a JSON record.
    init?(_ message: MailMessage) {
        guard message.kind == "mail", message.body.drop(while: \.isWhitespace).first == "{", let record = try? JSON(parsing: message.body),
              let kind = record["kind"].string, let project = record["project"].string else { return nil }
        self.kind = kind; self.project = project
        title = record["title"].string
        status = record["status"].string ?? ""
        pipelineId = record["pipelineId"].int; mrIid = record["mrIid"].int
        sha = record["sha"].string ?? ""; tag = record["tag"].string ?? ""
        jobs = record["jobs"].array.compactMap { job in
            guard let name = job["name"].string, !name.isEmpty, let status = job["status"].string, !status.isEmpty else { return nil }
            return Job(name: name, status: status)
        }
    }
    /// The title without what the state, the commit and the job list beside it already say.
    func shortTitle(_ title: String) -> String {
        if kind == "pipeline", let pipelineId, let match = title.firstMatch(of: /^Pipeline #\d+ \S+ on (.+?)(?: @\w+)?(?:;|$)/) { return "Pipeline #\(pipelineId) on \(match.1)" }
        if kind == "merge_request" { return title.replacing(/^(MR !\d+) \w+:/) { "\($0.output.1):" } }
        return kind == "release" ? title.replacing(/\ create$/, with: " released") : title
    }
    /// What this is news about; newer events of the same pipeline or merge request replace older ones.
    var about: String? { pipelineId.map { "\(project)#\($0)" } ?? mrIid.map { "\(project)!\($0)" } }
}

/// What a page needs to know about one message, worked out once.
struct PresentedMessage: Sendable {
    enum Tone { case danger, warning, success, neutral }
    var event: GitLabEvent?, title: String?, important: Bool, deliveryIssue: Bool, tone: Tone
    /// Everything a search looks through, in small letters.
    var haystack: String

    private static let failures: Set = ["failed", "error", "expired", "rejected"]
    private static let attention: Set = ["blocked", "uncertain", "gap", "unconfirmed", "pending", "manual"]
    private static let undelivered: Set = ["queued", "sending", "failed", "uncertain", "expired", "pending"]

    init(_ message: MailMessage) {
        event = GitLabEvent(message)
        title = event.map { $0.title ?? message.subject } ?? (message.kind == "mail" ? message.subject : nil)
        let detail = event.map { "\($0.kind.replacingOccurrences(of: "_", with: " ")) · \($0.project)" } ?? message.body
        let states = [message.deliveryState, message.consumptionState, message.result?.state, event?.status].compactMap { $0 }
        let danger = states.contains { Self.failures.contains($0) }, warning = states.contains { Self.attention.contains($0) }
        let hasError = message.lastError?.isEmpty == false
        let explicit = event == nil && message.body.range(of: #"(?mi)^\s*(?:>\s*)?(?:\[!(?:IMPORTANT|WARNING|CAUTION)\]|#{1,6}\s+(?:Important|Warning|Blockers?|Action required)\b|\*\*(?:Important|Warning|Blockers?|Action required)\s*:)"#, options: .regularExpression) != nil
        important = danger || warning || hasError || message.task != nil || message.result != nil || event?.kind == "release" || explicit
        deliveryIssue = Self.undelivered.contains(message.deliveryState ?? "") || hasError
        tone = danger ? .danger : warning || hasError ? .warning : message.result?.state == "completed" || event?.status == "success" ? .success : .neutral
        let found: [String?] = [title, detail, message.body, message.fromAgent, message.senderProfile, message.targetAgent, message.messageId, message.task?.id, message.result?.id, message.lastError]
        haystack = found.map { $0 ?? "" }.joined(separator: " ").lowercased()
    }
}

enum MailWords {
    static func state(_ state: String) -> String { state.replacingOccurrences(of: "_", with: " ") }
    static func delivery(_ message: MailMessage) -> String {
        let state = message.deliveryState
        if state == "stored" || (state == "delivered" && message.confirmation == "stored") { return "Stored" }
        if state == "legacy-http" || (state == "delivered" && message.confirmation == "legacy-http") { return "HTTP accepted" }
        if state == "pending" { return "Delivery unconfirmed" }
        return Self.state(state ?? "")
    }
}

enum MessageScope: String, CaseIterable {
    case all, important, saved, events, pending
    var label: String {
        switch self { case .all: "All messages"; case .important: "Important"; case .saved: "Saved"; case .events: "GitLab events"; case .pending: "Delivery problems" }
    }
}
struct MessageFilter: Equatable {
    var scope = MessageScope.all, agent = "", query = ""
    var narrowed: Bool { scope != .all || !agent.isEmpty || !query.isEmpty }

    func matches(_ message: MailMessage, _ presented: PresentedMessage, saved: Set<String>) -> Bool {
        if !agent.isEmpty, message.fromAgent != agent, message.senderProfile != agent, message.targetAgent != agent { return false }
        switch scope {
        case .all: break
        case .important: if !presented.important && !saved.contains(message.id) { return false }
        case .saved: if !saved.contains(message.id) { return false }
        case .events: if presented.event == nil { return false }
        case .pending: if !presented.deliveryIssue { return false }
        }
        let query = self.query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return query.isEmpty || presented.haystack.contains(query)
    }
}

/// A thread is one topic inside one project. No topic: the project's General thread. The subject never creates a thread.
struct ConversationThread: Identifiable, Hashable, Sendable {
    var key: String, label: String, project: String?
    var count = 0, unread = 0, latestAt: Milliseconds = 0, preview = "", agents: [String] = []
    var id: String { key }

    static func place(of message: MailMessage, _ presented: PresentedMessage?) -> (key: String, label: String, project: String?) {
        func clean(_ text: String?) -> String? { text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } }
        let project = clean(message.project) ?? clean(message.task?.project) ?? clean((presented?.event ?? GitLabEvent(message))?.project)
        let small = project?.lowercased() ?? ""
        if let topic = clean(message.thread) { return ("t:\(small)/\(topic.lowercased())", topic, project) }
        if let project { return ("p:\(small)", "General", project) }
        return ("general", "General", nil)
    }

    /// Threads with a project first, by project name; within a project the newest first.
    static func build(_ messages: [MailMessage], keys: [String: (key: String, label: String, project: String?)], presented: [String: PresentedMessage], drafts: [ConversationThread]) -> [ConversationThread] {
        var order: [String] = [], found: [String: ConversationThread] = [:], agents: [String: Set<String>] = [:]
        var latest: [String: MailMessage] = [:]
        for draft in drafts where found[draft.key] == nil {
            order.append(draft.key); found[draft.key] = ConversationThread(key: draft.key, label: draft.label, project: draft.project, latestAt: draft.latestAt, preview: draft.preview)
        }
        for message in messages {
            guard let place = keys[message.id] else { continue }
            if found[place.key] == nil { order.append(place.key); found[place.key] = ConversationThread(key: place.key, label: place.label, project: place.project) }
            if found[place.key]?.project == nil { found[place.key]?.project = place.project }
            found[place.key]?.count += 1
            if message.unread { found[place.key]?.unread += 1 }
            agents[place.key, default: []].formUnion([message.fromAgent, message.senderProfile, message.targetAgent].compactMap { $0 }.filter { !$0.isEmpty })
            if message.at >= found[place.key]!.latestAt { found[place.key]?.latestAt = message.at; latest[place.key] = message }
        }
        for (key, message) in latest {
            let shown = presented[message.id]
            let text = shown?.event != nil ? (shown?.title ?? "") : String(message.body.prefix(600)).replacing(/```\S*/, with: "").replacing(/[`*#]/, with: "")
            found[key]?.preview = String(text.replacing(/\s+/, with: " ").trimmingCharacters(in: .whitespaces).prefix(80))
        }
        return order.compactMap { key in var thread = found[key]; thread?.agents = (agents[key] ?? []).sorted(); return thread }.enumerated()
            .sorted { a, b in
                let (x, y) = (a.element, b.element)
                let (px, py) = (x.project ?? "", y.project ?? "")
                if px.isEmpty != py.isEmpty { return !px.isEmpty }
                if px != py { return px.localizedCompare(py) == .orderedAscending }
                return x.latestAt != y.latestAt ? x.latestAt > y.latestAt : a.offset < b.offset
            }.map(\.element)
    }
}
