// Long commands that agents started, and the open terminal sessions. Native form of monitor-ui/tasks.tsx and sessions.tsx.
import SwiftUI

private struct CommandTask: Decodable, Identifiable, Hashable, Sendable {
    var taskId: String, owner: String?, client: String?, device: String?, type: String?, traceId: String?, createdAt: Milliseconds?, updatedAt: Milliseconds?
    var state: String, exitCode: Int?, pid: Int?, cancelPending: Bool?, outputLimited: Bool?
    var id: String { taskId }
    var kind: String { Words.plain(type ?? "Command") }
    func status(stopping: Bool) -> String {
        if stopping || cancelPending == true { return "Cancellation requested" }
        switch state {
        case "working": return "Running"
        case "cancelled": return "Cancelled"
        case "completed": return exitCode == 0 ? "Completed" : "Command failed"
        case "unconfirmed": return "Unconfirmed"
        default: return "Worker error"
        }
    }
}
private struct CommandTasks: Decodable, Sendable { var tasks: [CommandTask]? }

private struct CommandRow: Identifiable {
    let task: CommandTask, status: String
    var id: String { task.taskId }
    var name: String { task.kind }
    var client: String { task.client ?? "" }
    var started: Double { task.createdAt ?? 0 }
    var picture: CommandMark {
        CommandMark(id: task.taskId, name: task.kind, client: client.isEmpty ? "Unknown" : client, status: status, from: task.createdAt, to: task.state == "working" ? nil : task.updatedAt ?? task.createdAt)
    }
}

struct CommandsPage: View {
    @Environment(Router.self) private var router
    private let feed = Feed<CommandTasks>.at("/tasks", every: .seconds(2))
    @Local private var query = ""
    @Local private var filter = "all"
    @Local private var selected = ""
    @Local private var stopped: Set<String> = []
    @Local private var order: [KeyPathComparator<CommandRow>] = []
    @Local private var asking = false
    @Local private var action = Action()
    @Local private var period: ClosedRange<Double>?
    @AppStorage("showing.commands") private var showing = Showing.picture

    var body: some View {
        let tasks = feed.value?.tasks ?? []
        let search = query.lowercased()
        var rows = tasks.map { CommandRow(task: $0, status: $0.status(stopping: stopped.contains($0.id))) }.filter { row in
            (filter == "all" || row.task.state == filter)
                && (period.map { p in row.task.createdAt.map { $0 <= p.upperBound && (row.task.state == "working" ? .infinity : row.task.updatedAt ?? $0) >= p.lowerBound } ?? false } ?? true)
                && (search.isEmpty || [row.task.taskId, row.client, row.task.device ?? "", row.task.type ?? "", row.status, row.task.traceId ?? ""].joined(separator: " ").lowercased().contains(search))
        }
        rows.sort(using: order)
        let task = tasks.first { $0.id == selected }
        return ListDetail(detailWidth: 340, showsDetail: task != nil) {
            VStack(spacing: 0) {
                HStack {
                    if feed.error != nil { Text("The task list is not answering. Anything shown is the last list received.").foregroundStyle(Color.dangerText).font(.callout).lineLimit(2) }
                    Spacer()
                    Picker("Task status", selection: $filter) {
                        Text("Any state").tag("all"); Text("Running").tag("working"); Text("Exited").tag("completed"); Text("Cancelled").tag("cancelled"); Text("Worker error").tag("error"); Text("Unconfirmed").tag("unconfirmed")
                    }.labelsHidden().fixedSize().help("Task status")
                }.padding(.horizontal, 16).padding(.vertical, 10)
                Divider()
                if let period { PickedSpan(span: period) { self.period = nil }.frame(maxWidth: .infinity, alignment: .leading).padding([.horizontal, .top], 16) }
                if rows.isEmpty {
                    if feed.value == nil, feed.error == nil { Skeleton(label: "Loading…") }
                    else {
                        Empty(feed.value == nil ? "Commands appear here once Nexus answers." : tasks.isEmpty ? "No commands yet. Long commands that agents start appear here." : "No matching commands.", symbol: "terminal")
                            .frame(maxHeight: .infinity)
                    }
                } else if showing == .list { table(rows) }
                else { CommandPicture(commands: rows.map(\.picture), selected: selected, select: { selected = $0 }, pick: { period = $0 }) }
                Divider()
                ScrollView { More("Terminal sessions") { TerminalSessions() }.padding(.horizontal, 16).padding(.vertical, 10) }
                    .frame(maxHeight: 220).fixedSize(horizontal: false, vertical: true)
            }
        } detail: {
            if let task { details(task) }
        }
        .following(feed)
        .searchable(text: $query, prompt: "Search commands")
        .toolbar { ToolbarItem(placement: .primaryAction) { ShowingPicker(showing: $showing) } }
        .confirmationDialog("Stop this command and everything it started?", isPresented: $asking, titleVisibility: .visible) {
            Button("Stop it", role: .destructive) { if let task { stop(task) } }
            Button("Keep running", role: .cancel) {}
        }
        .onChange(of: selected) { asking = false; action.note = "" }
    }

    private func table(_ rows: [CommandRow]) -> some View {
        Table(rows, selection: Binding(get: { selected.isEmpty ? nil : selected }, set: { selected = $0 ?? "" }), sortOrder: $order) {
            TableColumn("Command", value: \.name) { row in
                Text("\(row.name) \(Text(String(row.task.taskId.prefix(8))).foregroundStyle(.secondary).monospaced())").lineLimit(1).help(row.task.taskId)
                    .accessibilityLabel("Inspect task " + row.task.taskId)
            }.width(min: 140, ideal: 180)
            TableColumn("Started by", value: \.client) { Text($0.client).lineLimit(1).truncationMode(.middle).help($0.client) }.width(min: 70, ideal: 110)
            TableColumn("State", value: \.status) { StateLabel($0.status.lowercased().replacingOccurrences(of: " ", with: "_"), label: $0.status) }.width(min: 140, ideal: 150)
            TableColumn("Started", value: \.started) { row in Text(row.task.createdAt.map(Words.time) ?? "").monospacedDigit() }.width(min: 134, ideal: 140)
        }.alternatingRowBackgrounds(.disabled)
            .copiesRow(selected.isEmpty ? nil : selected) { id in
                guard let row = rows.first(where: { $0.id == id }) else { return id }
                return [row.name, row.client, row.status, row.task.createdAt.map(Words.time) ?? "", row.task.taskId].joined(separator: "\t")
            }
    }

    private func details(_ task: CommandTask) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DetailHead(title: task.kind, close: { selected = "" }) { EmptyView() }
                FactList([("State", task.status(stopping: stopped.contains(task.id))), ("Exit code", task.exitCode.map(String.init)), ("Started", task.createdAt.map(Words.time)),
                          ("Last change", task.updatedAt.map(Words.time)), ("Started by", task.client), ("Computer", task.device), ("Owner", task.owner), ("Process", task.pid.map(String.init)),
                          ("ID", task.taskId), ("Output", task.outputLimited == true ? "Older output was dropped" : nil)])
                ChipFlow {
                    if task.state == "working", task.cancelPending != true, !stopped.contains(task.id) {
                        Button("Stop command") { asking = true }.disabled(feed.error != nil || action.busy)
                    }
                    if let trace = task.traceId, !trace.isEmpty { Button("Open its calls") { router.open(.activity, "calls", trace) }.buttonStyle(.link) }
                }
                ActionNote(action: action)
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }.accessibilityLabel("Command details")
    }
    private func stop(_ task: CommandTask) {
        action.run {
            do { try await API.post("/api/tasks/cancel", ["taskId": .string(task.taskId)]) } catch { throw NexusError("Cancellation request not accepted") }
            stopped.insert(task.id)
            await feed.refresh()
        }
    }
}

private struct TerminalSessions: View {
    private struct Session: Decodable, Identifiable, Sendable {
        var session_id: String, pid: Int?, shell: String?, state: String?, started_at: Milliseconds?, ended_at: Milliseconds?, exit_code: Int?
        var id: String { session_id }
    }
    private struct Sessions: Decodable, Sendable { var sessions: [Session]? }
    /// Listing sessions is slow, so this reads only while its section is open.
    private let feed = Feed<Sessions>.at("/sessions", every: .seconds(10))

    var body: some View {
        Group {
            if feed.error != nil { ProblemText("Terminal sessions unavailable.") }
            else if let sessions = feed.value?.sessions {
                if sessions.isEmpty { Text("No terminal sessions.").foregroundStyle(.secondary) }
                else {
                    Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 4) {
                        GridRow { ForEach(["Session", "PID", "Shell", "State", "Duration", "Exit code"], id: \.self) { Text($0).foregroundStyle(.secondary) } }
                        ForEach(sessions) { session in
                            GridRow {
                                Text(String(session.session_id.prefix(8))).monospaced()
                                Text(session.pid.map(String.init) ?? "—").monospacedDigit()
                                Text(session.shell ?? "").lineLimit(1).truncationMode(.middle).help(session.shell ?? "")
                                StateLabel(session.state ?? "")
                                Text(Words.duration(max(0, (session.ended_at ?? Date.now.timeIntervalSince1970 * 1000) - (session.started_at ?? 0)))).monospacedDigit()
                                Text(session.exit_code.map(String.init) ?? "—").monospacedDigit()
                            }.textSelection(.enabled)
                        }
                    }.font(.callout)
                }
            } else { Text("Checking sessions…").foregroundStyle(.secondary) }
        }.following(feed)
    }
}
