// What each agent did, start to finish, on every computer it used. Same rules as monitor-ui/agent-sessions.ts.
import SwiftUI

/// The work of one agent: one connection, until it rests for half an hour.
struct AgentWork: Identifiable {
    struct Change: Identifiable { let id: String, path: String, tool: String, at: Milliseconds, device: String? }
    let id: String, client: String, folder: String?, runs: [Run]
    let started: Milliseconds, ended: Milliseconds, failed: Int, running: Bool, computers: [String], changed: [Change]
    var title: String { Words.plain(client.replacingOccurrences(of: "-", with: " ")) + (folder.map { " in " + $0 } ?? "") }

    private static let rest: Milliseconds = 30 * 60_000
    private static let changes: Set<String> = ["write_file", "edit_file", "append_file", "copy_file", "move_file", "create_directory", "upload_file", "transfer_file", "replace_in_files", "change_files", "map_files", "build_diagram"]

    init(stream: String, runs: [Run]) {
        let agent = runs.last { $0.agentId != nil }?.agentId
        id = "\(stream)@\(runs[0].started)"
        client = agent?.replacingOccurrences(of: "-[0-9a-f]{6}$", with: "", options: .regularExpression) ?? runs[runs.count - 1].client ?? "Unknown"
        folder = runs.last { $0.folder != nil }?.folder
        self.runs = runs
        started = runs[0].started
        ended = runs.map { $0.started + ($0.ms ?? 0) }.max() ?? runs[0].started
        failed = runs.filter(\.failed).count
        running = runs.contains { $0.shownStatus == "running" }
        computers = Array(Set(runs.compactMap(\.device))).sorted()
        var latest: [String: Change] = [:]
        for run in runs where Self.changes.contains(run.tool) && run.status == "passed" && run.outcome != "preview" {
            guard let path = run.target else { continue }
            let key = (run.device ?? "") + path
            latest[key] = Change(id: key, path: path, tool: run.tool, at: run.started, device: run.device)
        }
        changed = latest.values.sorted { $0.at > $1.at }
    }

    /// Newest first. Records from before connections were noted go by client.
    static func sessions(_ runs: [Run]) -> [AgentWork] {
        var found: [AgentWork] = []
        for (stream, calls) in Dictionary(grouping: runs.filter { $0.source != "peer" }, by: { $0.conn ?? "client:" + ($0.client ?? "") }) {
            var part: [Run] = [], end: Milliseconds = 0
            for run in calls.sorted(by: { $0.started < $1.started }) {
                if !part.isEmpty, run.started - end > rest { found.append(AgentWork(stream: stream, runs: part)); part = [] }
                end = part.isEmpty ? run.started + (run.ms ?? 0) : max(end, run.started + (run.ms ?? 0))
                part.append(run)
            }
            if !part.isEmpty { found.append(AgentWork(stream: stream, runs: part)) }
        }
        return found.sorted { $0.ended > $1.ended }
    }
}

struct SessionsPage: View {
    let runs: [Run], loading: Bool, failure: String?
    @Local private var selected: String?
    @Local private var sessions: [AgentWork] = []

    var body: some View {
        Group {
            if sessions.isEmpty {
                ContentUnavailableView(failure ?? (loading ? "Reading the run log…" : "No agent has used Nexus in this period."), systemImage: "person.2")
            } else {
                HSplitView {
                    List(sessions, selection: $selected) { work in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(work.title).fontWeight(.medium)
                            Text(summary(work)).font(.callout).foregroundStyle(.secondary).monospacedDigit()
                        }.tag(work.id)
                    }
                    .frame(minWidth: 240, idealWidth: 300, maxWidth: 420)
                    if let work = sessions.first(where: { $0.id == selected }) ?? sessions.first { SessionStory(work: work).id(work.id) }
                }
            }
        }
        .onChange(of: runs, initial: true) { _, new in sessions = AgentWork.sessions(new) }
    }

    private func summary(_ work: AgentWork) -> String {
        [work.running ? "Running" : moment(work.ended), "\(work.runs.count) calls", work.failed > 0 ? "\(work.failed) failed" : nil].compactMap { $0 }.joined(separator: " · ")
    }
}

private func moment(_ at: Milliseconds) -> String { Date(timeIntervalSince1970: at / 1000).formatted(.dateTime.day().month().hour().minute()) }
private func clock(_ at: Milliseconds) -> String { Date(timeIntervalSince1970: at / 1000).formatted(.dateTime.hour().minute().second()) }

private struct SessionStory: View {
    let work: AgentWork
    @Local private var failedOnly = false
    private var steps: [Run] { work.runs.reversed().filter { !failedOnly || $0.failed } }

    var body: some View {
        List {
            Section {
                ForEach(steps) { run in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(clock(run.started)).monospacedDigit().foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(Words.tool(run.tool) + (run.device.map { " on " + $0 } ?? ""))
                            if let target = run.target { Text(target).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
                        }
                        Spacer(minLength: 8)
                        if run.shownStatus != "passed" { Text(Words.plain(run.errorType ?? run.shownStatus)).foregroundStyle(run.failed ? Color.red : Color.secondary) }
                        if let ms = run.ms { Text(Words.duration(ms)).monospacedDigit().foregroundStyle(.secondary) }
                    }
                }
            } header: {
                HStack {
                    Text("\(moment(work.started)) to \(work.running ? "now" : moment(work.ended))" + (work.computers.isEmpty ? "" : " · also on " + work.computers.joined(separator: ", ")))
                    Spacer()
                    if work.failed > 0 { Toggle("Failed only", isOn: $failedOnly).toggleStyle(.switch).controlSize(.mini) }
                }
            }
            if !work.changed.isEmpty, !failedOnly {
                Section("Changed") {
                    ForEach(work.changed) { change in
                        HStack(alignment: .firstTextBaseline) {
                            Text(change.path + (change.device.map { " on " + $0 } ?? "")).textSelection(.enabled)
                            Spacer(minLength: 8)
                            Text(Words.tool(change.tool) + " " + clock(change.at)).foregroundStyle(.secondary).monospacedDigit()
                        }
                    }
                }
            }
        }
        .frame(minWidth: 420, maxWidth: .infinity)
    }
}
