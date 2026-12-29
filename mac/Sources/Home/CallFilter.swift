import SwiftUI

let callKinds = ["Browser", "Desktop", "Terminal", "Search", "Network", "Agents", "Decisions", "Visual", "Nexus"]
let callStatuses = ["passed", "error", "blocked", "running", "unconfirmed"]

/// What narrows the list of calls. The range is a part, in percent, of the time the calls cover.
struct CallFilter: Equatable {
    var query = ""
    var kind = "All"
    var status = ""
    var backend = ""
    var session = ""
    var client = ""
    var tool = ""
    var least = ""
    var most = ""
    var steps = ""
    var decisions = ""
    var range: ClosedRange<Double> = 0...100

    /// The filters that hide behind "Filters".
    var hidden: Int { [backend, session, client, tool, least, most, steps, decisions].filter { !$0.isEmpty }.count }
    var active: Bool { hidden > 0 || !query.isEmpty || !status.isEmpty || kind != "All" || range != 0...100 }

    func matches(_ run: Run, at now: Milliseconds) -> Bool {
        if kind != "All", kind == "Errors" ? !run.failed : Words.group(run.tool) != kind { return false }
        if !status.isEmpty, !(status == "attention" ? ["error", "blocked", "unconfirmed"] : [status]).contains(run.shownStatus) { return false }
        for (wanted, value) in [(tool, run.tool), (backend, run.backend), (session, run.session), (client, run.client)] where !wanted.isEmpty && value != wanted { return false }
        let limits: [(String, Double?, Double, Double)] = [(least, run.ms, 1000, 1), (most, run.ms, 1000, -1), (steps, run.steps.map(Double.init), 1, 1), (decisions, run.decisions.map(Double.init), 1, 1)]
        for (text, value, scale, direction) in limits {
            guard let limit = Double(text) else { continue }
            guard let value, direction * (value - limit * scale) >= 0 else { return false }
        }
        if query.isEmpty { return true }
        let words = [run.tool, Words.tool(run.tool), run.id, run.session, run.backend, run.shownStatus, run.client, run.peer, run.agentId, run.fleetJobId, run.workflowId, run.workflowStepId, run.taskId, run.traceId, run.messageId, run.outcome]
        return words.map { $0 ?? "" }.joined(separator: " ").localizedCaseInsensitiveContains(query)
    }
}

/// One line of the table of calls.
struct CallRow: Identifiable {
    let run: Run, tool: String, client: String, status: String, started: Milliseconds, duration: Double
    var id: String { run.id }
    var known: Bool { duration >= 0 }
    init(_ run: Run, at now: Milliseconds) {
        self.run = run
        tool = Words.tool(run.tool)
        client = run.peer ?? run.client ?? Words.group(run.tool)
        status = run.shownStatus
        started = run.started
        duration = run.duration(at: now) ?? -1
    }
}

/// The filters, the order and the chosen call, kept while the person moves between the tabs of Home.
@MainActor @Observable final class CallsModel {
    var filter = CallFilter()
    var selected: String?
    var advanced = false
    var order = [KeyPathComparator(\CallRow.started, order: .reverse)]

    /// An address with a call, a trace or an agent's name starts a fresh search for it.
    func open(_ text: String) {
        filter = CallFilter(query: text)
        selected = text
    }
    func clear() {
        filter = CallFilter()
        selected = nil
    }
    func rows(_ runs: [Run], at now: Milliseconds, window: ClosedRange<Milliseconds>) -> [CallRow] {
        var rows = runs.filter { $0.started <= window.upperBound && $0.started + ($0.duration(at: now) ?? 0) >= window.lowerBound && filter.matches($0, at: now) }
            .map { CallRow($0, at: now) }
        rows.sort(using: order)
        // A call without a duration is neither the shortest nor the longest: it goes last.
        if order.first?.keyPath == \CallRow.duration { rows = rows.filter(\.known) + rows.filter { !$0.known } }
        return rows
    }
}
