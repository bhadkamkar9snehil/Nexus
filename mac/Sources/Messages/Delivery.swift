// What happened to messages after Send: sent, received by agents, and grouped.
import SwiftUI

struct DeliveryView: View {
    private enum Part: String, CaseIterable { case sent = "Sent", received = "Received by agents", grouped = "Grouped" }
    @AppStorage("showing.delivery") private var showing = Showing.picture
    @Local private var part = Part.sent

    var body: some View {
        ScrollPage(width: 760) {
            Picker("Show", selection: $part) { ForEach(Part.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
            switch part {
            case .sent: SentDeliveries(showing: showing)
            case .received: ReceivedDeliveries(showing: showing)
            case .grouped: GroupedDeliveries(showing: showing)
            }
        }
        .toolbar { ToolbarItem(placement: .primaryAction) { ShowingPicker(showing: $showing) } }
    }
}

private struct ProcessingEntry: Decodable, Hashable, Sendable { var seq: Int?, state: String?, generation: Int?, at: Milliseconds?, evidence: String? }

private struct DeliveryReceipts: View {
    let history: [ProcessingEntry]
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(history.enumerated()), id: \.offset) { _, entry in
                MessageFlow(spacing: 12) {
                    if let at = entry.at { Text(Words.time(at)).foregroundStyle(.secondary).monospacedDigit() }
                    StateLabel(entry.state ?? "")
                    if let evidence = entry.evidence, !evidence.isEmpty { Text(evidence).textSelection(.enabled) }
                }
            }
        }.font(.callout)
    }
}

/// One record of a list: its lines, divided from the next.
private struct DeliveryEntry<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 5) { content }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 9)
        Divider()
    }
}

private struct DeliveryPages: View {
    @Binding var before: Int?
    let next: Int?
    var body: some View {
        if before != nil || next != nil {
            HStack(spacing: 8) {
                if before != nil { Button("Newest") { before = nil } }
                if let next { Button("Older") { before = next } }
            }.padding(14)
        }
    }
}

// MARK: Sent

private struct OutboxAnswer: Decodable, Sendable {
    struct Queue: Decodable, Sendable { var peer: String?, depth: Int?, nextAttemptAt: Milliseconds? }
    struct Item: Decodable, Identifiable, Sendable {
        var id: String?, messageId: String?, peer: String?, state: String?, consumptionState: String?, consumptionEvidence: String?, confirmation: String?
        var attempts: Int?, createdAt: Milliseconds?, nextAttemptAt: Milliseconds?, lastError: String?, expiresAt: Milliseconds?
        var key: String { id ?? messageId ?? "" }
    }
    var queues: [Queue]?, messages: [Item]?, nextBefore: Int?
}

private struct SentDeliveries: View {
    let showing: Showing
    @Local private var before: Int?

    var body: some View {
        SentPage(showing: showing, before: $before).id(before)
    }
}
private struct SentPage: View {
    let showing: Showing
    @Binding var before: Int?
    @Local private var action = Action()
    @Local private var history: (id: String, entries: [ProcessingEntry])?
    @Local private var day: String?

    private var feed: Feed<OutboxAnswer> { .at("/api/mail/outbox" + (before.map { "?before=\($0)" } ?? ""), every: .milliseconds(2500)) }

    var body: some View {
        let data = feed.value
        Group {
            if showing == .picture, let data, data.messages?.isEmpty == false { picture(data) } else { list(data) }
        }
        .following(feed)
    }

    private static func day(_ item: OutboxAnswer.Item) -> String {
        item.createdAt.map { Words.date($0).formatted(.dateTime.day().month(.abbreviated)) } ?? "No date"
    }

    /// Messages per day by result. Waiting and failed ones stay below without a click.
    private func picture(_ data: OutboxAnswer) -> some View {
        let items = data.messages ?? []
        let marks = items.sorted { ($0.createdAt ?? 0) > ($1.createdAt ?? 0) }.map { DeliveryMark(group: Self.day($0), result: DeliveryResult($0.state), count: 1) }
        let failed = marks.filter { $0.result == .failed }.count, waiting = marks.filter { $0.result == .waiting }.count
        let open = items.filter { [.failed, .waiting].contains(DeliveryResult($0.state)) }
        let chosen = items.filter { Self.day($0) == day && ![.failed, .waiting].contains(DeliveryResult($0.state)) }
        let scope = before != nil || data.nextBefore != nil ? "of the \(items.count) sent messages shown" : items.count == 1 ? "of 1 sent message" : "of \(items.count) sent messages"
        let finding = failed == 0 && waiting == 0 ? (items.allSatisfy { DeliveryResult($0.state) == .done } ? "All \(scope.dropFirst(3)) were delivered" : "Nothing is failed or waiting, \(scope)")
            : [failed > 0 ? "\(failed) failed" : nil, waiting > 0 ? "\(waiting) still waiting" : nil].compactMap { $0 }.joined(separator: " and ") + ", " + scope
        return VStack(alignment: .leading, spacing: 14) {
            if let error = feed.error { Text(error).foregroundStyle(Color.dangerText) }
            if action.failed { ActionNote(action: action) }
            PictureTitle(finding, note: items.count == 1 && failed == 0 && waiting == 0 ? nil : "Messages per day. Click a day to see its messages.")
            DeliveryChart(marks: marks, selected: $day)
            if !open.isEmpty || !chosen.isEmpty {
                Panel(day.map { chosen.isEmpty ? "Failed and waiting" : "Failed, waiting and \($0)" } ?? "Failed and waiting", padded: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array((open + chosen).enumerated()), id: \.element.key) { _, item in entry(item) }
                    }
                }
            }
            DeliveryPages(before: $before, next: data.nextBefore)
        }
    }

    private func list(_ data: OutboxAnswer?) -> some View {
        Panel("Sent messages", padded: false) {
            VStack(alignment: .leading, spacing: 0) {
                if let error = feed.error { Text(error).foregroundStyle(Color.dangerText).padding(14) }
                if action.failed { ActionNote(action: action).padding(14) }
                ForEach(data?.queues ?? [], id: \.peer) { queue in
                    DeliveryEntry {
                        HStack {
                            Text("\(Words.many(queue.depth ?? 0, "message")) waiting for \(queue.peer ?? "")").fontWeight(.medium).lineLimit(1)
                            Spacer()
                            if let next = queue.nextAttemptAt { Text("Next try \(Words.time(next))").font(.callout).foregroundStyle(.secondary) }
                        }
                    }
                }
                if let data {
                    if data.queues?.isEmpty != false && data.messages?.isEmpty != false { Empty("Nothing is waiting to be sent.", symbol: "tray") }
                } else if feed.error == nil { Empty("Loading…") }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array((data?.messages ?? []).enumerated()), id: \.element.key) { _, item in entry(item) }
                }
                DeliveryPages(before: $before, next: data?.nextBefore)
            }
        }
    }

    private func control(_ id: String, _ what: String) {
        action.run { try await API.post("/api/mail/" + what, ["id": .string(id)]); await feed.refresh() }
    }

    private func entry(_ item: OutboxAnswer.Item) -> some View {
        DeliveryEntry {
            HStack(spacing: 12) {
                Text(item.peer ?? "Previous pairing").fontWeight(.medium).lineLimit(1).help("Message " + item.key)
                if let state = item.state { StateLabel(state) }
                Spacer()
                if let at = item.createdAt { Text(Words.time(at)).font(.caption).foregroundStyle(.secondary) }
            }
            let facts = [(item.attempts ?? 0) > 1 ? "Tried \(item.attempts!) times" : nil, item.confirmation.map(Words.plain), item.consumptionState.map { "Agent: " + Words.plain($0).lowercased() },
                         item.consumptionEvidence, item.nextAttemptAt.map { "Next try " + Words.time($0) }, item.expiresAt.map { "Expires " + Words.time($0) }].compactMap { $0 }.filter { !$0.isEmpty }
            if !facts.isEmpty { Text(facts.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
            if let error = item.lastError, !error.isEmpty { Text(error).font(.callout).foregroundStyle(Color.dangerText).textSelection(.enabled) }
            let retry = item.state == "failed" && (item.expiresAt ?? 0) > Date.now.timeIntervalSince1970 * 1000
            if item.consumptionState != nil || item.state == "queued" || retry {
                HStack(spacing: 8) {
                    if item.consumptionState != nil {
                        Button("Show history") {
                            action.run {
                                struct Answer: Decodable { let history: [ProcessingEntry]? }
                                let answer: Answer = try await API.get("/api/mail/receipts?id=" + API.part(item.key))
                                history = (item.key, answer.history ?? [])
                            }
                        }
                    }
                    if item.state == "queued" { Button("Cancel message") { control(item.key, "cancel") }.disabled(action.busy) }
                    if retry { Button("Try again") { control(item.key, "retry") }.help("Correct the settings of that computer first").disabled(action.busy) }
                }.controlSize(.small)
            }
            if let history, history.id == item.key {
                DeliveryReceipts(history: history.entries)
                Button("Hide history") { self.history = nil }.buttonStyle(.borderless).controlSize(.small)
            }
        }
    }
}

// MARK: Received by agents

private struct ProcessingAnswer: Decodable, Sendable {
    struct Item: Decodable, Sendable { var key: String { recordId ?? messageId ?? "" }
        var recordId: String?, messageId: String?, agent: String?, peer: String?, state: String?, updatedAt: Milliseconds?, evidence: String?, attempts: Int? }
    /// The service writes these flags as 0 and 1.
    struct Consumer: Decodable, Sendable { var agent: String?, enabled: JSON? }
    var rows: [Item]?, history: [ProcessingEntry]?, legacyHistoryBefore: Int?, nextBefore: Int?, consumers: [Consumer]?
}

private struct ReceivedDeliveries: View {
    let showing: Showing
    @Local private var before: Int?
    @Local private var selected = ""

    var body: some View {
        let path = "/api/mail/consumption" + (!selected.isEmpty ? "?id=" + API.part(selected) : before.map { "?before=\($0)" } ?? "")
        ReceivedPage(showing: showing, path: path, before: $before, selected: $selected)
        ConsumerSetup(path: path)
    }
}

private struct ReceivedPage: View {
    let showing: Showing
    let path: String
    @Binding var before: Int?
    @Binding var selected: String
    @Local private var evidence = ""
    @Local private var action = Action()
    @Local private var agent: String?

    private var feed: Feed<ProcessingAnswer> { .at(path, every: .milliseconds(2500)) }

    var body: some View {
        let feed = feed, data = feed.value
        Group {
            if showing == .picture, selected.isEmpty, let data, data.rows?.isEmpty == false { picture(data, feed) } else { list(data, feed) }
        }
        .following(feed).id(path)
    }

    private static func open(_ item: ProcessingAnswer.Item) -> Bool { ["uncertain", "gap", "failed"].contains(item.state ?? "") }

    /// Messages per agent by how far it got. What needs a check stays below without a click.
    private func picture(_ data: ProcessingAnswer, _ feed: Feed<ProcessingAnswer>) -> some View {
        let rows = data.rows ?? []
        let marks = rows.map { DeliveryMark(group: $0.agent ?? "Unknown", result: DeliveryResult($0.state), count: 1) }
        let failed = marks.filter { $0.result == .failed }.count, unclear = rows.filter { ["uncertain", "gap"].contains($0.state ?? "") }.count
        let waiting = marks.filter { $0.result == .waiting }.count - unclear
        let shown = rows.filter { Self.open($0) || ($0.agent ?? "Unknown") == agent }
        let scope = before != nil || data.nextBefore != nil ? "of the \(rows.count) received messages shown" : rows.count == 1 ? "of 1 received message" : "of \(rows.count) received messages"
        let parts = [unclear > 0 ? "\(unclear) need\(unclear == 1 ? "s" : "") a check" : nil, failed > 0 ? "\(failed) failed" : nil, waiting > 0 ? "\(waiting) waiting" : nil].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 14) {
            if let error = feed.error { Text(error).foregroundStyle(Color.dangerText) }
            if action.failed { ActionNote(action: action) }
            PictureTitle((parts.isEmpty ? "Nothing needs a check" : parts.joined(separator: ", ")) + ", " + scope, note: "Messages per agent. Click an agent to see its messages.")
            DeliveryChart(marks: marks, selected: $agent)
            if let older = data.legacyHistoryBefore, older != 0 {
                Text("Messages up to \(older) are older than receipts, so what happened to them is unknown.").font(.callout).foregroundStyle(.secondary)
            }
            if !shown.isEmpty {
                Panel(agent ?? "Needs a check", padded: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(shown.enumerated()), id: \.element.key) { _, item in entry(item, feed) }
                    }
                }
            }
            DeliveryPages(before: $before, next: data.nextBefore)
        }
    }

    private func list(_ data: ProcessingAnswer?, _ feed: Feed<ProcessingAnswer>) -> some View {
        Panel("Received messages", padded: false) {
            VStack(alignment: .leading, spacing: 0) {
                if let error = feed.error { Text(error).foregroundStyle(Color.dangerText).padding(14) }
                if action.failed { ActionNote(action: action).padding(14) }
                if !selected.isEmpty { Button("All messages") { selected = ""; evidence = "" }.padding(14) }
                if let older = data?.legacyHistoryBefore, older != 0 {
                    Text("Messages up to \(older) are older than receipts, so what happened to them is unknown.").font(.callout).foregroundStyle(.secondary).padding(14)
                }
                if let data { if data.rows?.isEmpty != false { Empty("No agent has received a message yet.", symbol: "tray") } }
                else if feed.error == nil { Empty("Loading…") }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array((data?.rows ?? []).enumerated()), id: \.element.key) { _, item in entry(item, feed) }
                }
                if !selected.isEmpty, let history = data?.history { DeliveryReceipts(history: history).padding(14) }
                if selected.isEmpty { DeliveryPages(before: $before, next: data?.nextBefore) }
            }
        }
    }

    private func entry(_ item: ProcessingAnswer.Item, _ feed: Feed<ProcessingAnswer>) -> some View {
        let id = item.recordId ?? ""
        return DeliveryEntry {
            HStack(spacing: 12) {
                Text(item.agent ?? "").fontWeight(.medium).lineLimit(1).help("Message " + (item.messageId ?? ""))
                if let state = item.state { StateLabel(state) }
                Spacer()
                if let at = item.updatedAt { Text(Words.time(at)).font(.caption).foregroundStyle(.secondary) }
            }
            Text("From \(item.peer ?? "")" + ((item.attempts ?? 0) > 1 ? " · tried \(item.attempts!) times" : "") + (item.evidence.map { $0.isEmpty ? "" : " · " + $0 } ?? ""))
                .font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
            if selected != id { Button("Show history") { selected = id; evidence = "" }.controlSize(.small) }
            else if ["uncertain", "agent_claimed", "gap"].contains(item.state ?? "") {
                TextField("What you checked", text: $evidence).textFieldStyle(.roundedBorder).frame(maxWidth: 420)
                HStack(spacing: 8) {
                    Button("It was done") { resolve(id, "processed", feed) }
                    Button("It failed") { resolve(id, "failed", feed) }
                }.controlSize(.small).disabled(evidence.isEmpty || action.busy)
            }
        }
    }
    private func resolve(_ id: String, _ state: String, _ feed: Feed<ProcessingAnswer>) {
        action.run {
            try await API.post("/api/mail/resolve", ["recordId": .string(id), "state": .string(state), "evidence": .string(evidence)])
            evidence = ""
            await feed.refresh()
        }
    }
}

private struct ConsumerSetup: View {
    let path: String
    @Local private var agent = "@inbox"
    @Local private var safe = false
    @Local private var token = ""
    @Local private var action = Action()

    var body: some View {
        let feed = Feed<ProcessingAnswer>.at(path, every: .milliseconds(2500))
        let consumers = feed.value?.consumers ?? []
        More("Let an agent collect its messages itself", note: consumers.isEmpty ? nil : "\(consumers.count)") {
            VStack(alignment: .leading, spacing: 10) {
                Text("The agent signs in with a token, saved as NEXUS_CONSUMER_TOKEN for the agent and its Nexus connection.").fixedSize(horizontal: false, vertical: true)
                ForEach(Array(consumers.enumerated()), id: \.offset) { _, consumer in
                    HStack {
                        Text(consumer.agent ?? "").fontWeight(.medium).lineLimit(1)
                        Spacer()
                        StateLabel(consumer.enabled?.bool == true || (consumer.enabled?.int ?? 0) != 0 ? "enabled" : "revoked")
                    }
                }
                LabeledContent("Agent") {
                    TextField("Agent", text: $agent).labelsHidden().textFieldStyle(.roundedBorder).frame(maxWidth: 280)
                        .help("@inbox stands for messages without a named agent").onChange(of: agent) { token = "" }
                }
                Toggle(isOn: $safe) {
                    Text("Work may run twice")
                    Text("An interrupted message is then handed over again").font(.caption).foregroundStyle(.secondary)
                }.toggleStyle(.switch)
                HStack(spacing: 8) {
                    Button("Turn on") { configure(true, false, feed) }
                    Button("New token") { configure(true, true, feed) }.buttonStyle(.borderless)
                    Button("Turn off") { configure(false, false, feed) }.buttonStyle(.borderless)
                }.disabled(action.busy)
                ActionNote(action: action)
                if !token.isEmpty {
                    LabeledContent("Token, shown only now") { SecureField("Token", text: .constant(token)).labelsHidden().textFieldStyle(.roundedBorder).frame(maxWidth: 280) }
                    Button("Copy token") { if !RichClipboard.copy(token) { action.note = "Copy failed"; action.failed = true } }
                }
            }
            .padding(.leading, 4)
        }
    }
    private func configure(_ enabled: Bool, _ rotate: Bool, _ feed: Feed<ProcessingAnswer>) {
        token = ""
        action.run {
            let answer = try await API.post("/api/mail/consumer", ["agent": .string(agent), "enabled": .bool(enabled), "replaySafe": .bool(safe), "rotate": .bool(rotate)])
            token = answer["token"].string ?? ""
            await feed.refresh()
        }
    }
}

// MARK: Grouped

private struct GroupedAnswer: Decodable, Sendable {
    struct Batch: Decodable, Sendable { var id: String?, peer: String?, agent: String?, created: Milliseconds?, count: Int?, state: String?, prior: String?, reason: String? }
    struct Waiting: Decodable, Sendable { var peer: String?, agent: String?, count: Int?, oldest: Milliseconds? }
    var queued: Int?, blocked: Int?, batches: [Batch]?, waiting: [Waiting]?
}

private struct GroupedDeliveries: View {
    let showing: Showing
    @Local private var agent: String?
    private let feed = Feed<GroupedAnswer>.at("/api/fleet/chat-batches", every: .seconds(5))

    var body: some View {
        let data = feed.value
        Group {
            if showing == .picture, let data, data.batches?.isEmpty == false || data.waiting?.isEmpty == false { picture(data) } else { list(data) }
        }
        .following(feed)
    }

    private func picture(_ data: GroupedAnswer) -> some View {
        let waiting = data.waiting ?? [], batches = data.batches ?? []
        let marks = waiting.map { DeliveryMark(group: $0.agent ?? "Unknown", result: .waiting, count: $0.count ?? 0) }
            + batches.map { DeliveryMark(group: $0.agent ?? "Unknown", result: DeliveryResult($0.state), count: $0.count ?? 0) }
        let total = { (result: DeliveryResult) in marks.filter { $0.result == result }.reduce(0) { $0 + $1.count } }
        let failed = total(.failed), held = total(.waiting)
        let parts = [failed > 0 ? "\(Words.many(failed, "grouped message")) failed" : nil, held > 0 ? "\(Words.many(held, "message")) waiting" : nil].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 14) {
            if let error = feed.error { Text(error).foregroundStyle(Color.dangerText) }
            if let blocked = data.blocked, blocked > 0 { Text("\(Words.many(blocked, "message")) too long to group").foregroundStyle(Color.warningText) }
            PictureTitle(parts.isEmpty ? "Nothing grouped is failed or waiting" : parts.joined(separator: " and "), note: "Messages per agent. Click an agent to see its groups.")
            DeliveryChart(marks: marks, selected: $agent)
            let failedBatches = batches.filter { DeliveryResult($0.state) == .failed || ($0.agent ?? "Unknown") == agent }
            let chosen = waiting.filter { ($0.agent ?? "Unknown") == agent }
            if !failedBatches.isEmpty || !chosen.isEmpty {
                Panel(agent ?? "Failed", padded: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(chosen.enumerated()), id: \.offset) { _, row in waitingRow(row) }
                        ForEach(Array(failedBatches.enumerated()), id: \.offset) { _, batch in batchRow(batch) }
                    }
                }
            }
        }
    }

    private func waitingRow(_ row: GroupedAnswer.Waiting) -> some View {
        DeliveryEntry {
            HStack { Text(row.agent ?? "").fontWeight(.medium).lineLimit(1); Spacer(); StateLabel("waiting") }
            Text("\(Words.many(row.count ?? 0, "message")) from \(row.peer ?? "")" + (row.oldest.map { " since " + Words.time($0) } ?? "")).font(.callout).foregroundStyle(.secondary)
        }
    }

    private func batchRow(_ batch: GroupedAnswer.Batch) -> some View {
        DeliveryEntry {
            HStack { Text(batch.agent ?? "").fontWeight(.medium).lineLimit(1); Spacer(); StateLabel(batch.state ?? "") }
            Text(["\(Words.many(batch.count ?? 0, "message")) from \(batch.peer ?? "")", batch.created.map(Words.time), batch.prior?.isEmpty == false ? "same session as before" : nil, batch.reason]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
        }
    }

    private func list(_ data: GroupedAnswer?) -> some View {
        Panel("Grouped messages", padded: false) {
            VStack(alignment: .leading, spacing: 0) {
                if data == nil { Empty(feed.error ?? "Loading…") }
                if let blocked = data?.blocked, blocked > 0 { Text("\(Words.many(blocked, "message")) too long to group").foregroundStyle(Color.warningText).padding(14) }
                ForEach(Array((data?.waiting ?? []).enumerated()), id: \.offset) { _, row in waitingRow(row) }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array((data?.batches ?? []).enumerated()), id: \.offset) { _, batch in batchRow(batch) }
                }
                if let data, data.batches?.isEmpty != false, data.waiting?.isEmpty != false { Empty("No grouped messages. Turn on grouping for an agent under How it runs.", symbol: "square.stack.3d.up") }
            }
        }
    }
}
