// Workflows run several steps on agents, in order. Native form of monitor-ui/workflows.tsx.
import SwiftUI

/// A workflow with everything its page shows; Core's `Workflow` carries only what the task list needs.
struct FlowRecord: Decodable, Identifiable, Hashable, Sendable {
    var id: String, title: String, state: String, revision: Int?, deadline: String?, maxParallel: Int?, cancelRequested: Bool?, paused: Bool?
    var maxAddedSteps: Int?, addedCount: Int?, steps: [FlowStepRecord]?, usage: Usage?
    struct Usage: Decodable, Hashable, Sendable { var reported: Double?, unknown: Double? }
    var all: [FlowStepRecord] { steps ?? [] }
    var finished: Int { all.filter(\.done).count }
    var over: Bool { cancelRequested == true || finished == all.count }
    var due: String { deadline.flatMap(Words.date(iso:)).map(Words.time) ?? "" }
    static func stateText(_ state: String) -> String {
        ["pending": "Pending", "waiting": "Waiting", "approval": "Needs approval", "dispatching": "Dispatching", "running": "Running", "review": "Needs review", "ci_wait": "Waiting for CI",
         "replaced": "Repair queued", "accepted": "Accepted", "failed": "Failed", "cancelled": "Cancelled", "skipped": "Skipped", "rejected": "Rejected", "uncertain": "Uncertain",
         "active": "Active", "attention": "Needs attention", "completed": "Completed", "cancelling": "Cancelling", "paused": "Paused"][state] ?? Words.plain(state)
    }
}
struct FlowStepRecord: Decodable, Identifiable, Hashable, Sendable {
    struct Result: Decodable, Hashable, Sendable { var answer: String? }
    struct Handoff: Decodable, Hashable, Sendable { var summary: String?, evidence: [String]? }
    var id: String, state: String, goal: String?, acceptance: String?, kind: String?, target: String?, targetUsed: String?, dependsOn: [String]?, resources: [String]?
    var parentStep: String?, resumeFrom: String?, cancelAfterTurn: JSON?, boundaryGuidance: [JSON]?, ciReadError: String?, ciEvidence: JSON?, note: String?, reviewEvidence: String?, result: Result?, handoff: Handoff?
    /// Will not run again. Blocked and uncertain steps still need a person.
    var done: Bool { ["accepted", "failed", "cancelled", "skipped", "rejected", "replaced"].contains(state) }
    var cancelling: Bool { switch cancelAfterTurn { case .bool(let yes): yes; case .null, nil: false; default: true } }
}
struct FlowRecords: Decodable, Sendable { var workflows: [FlowRecord]? }

struct WorkflowsPage: View {
    let arg: String
    @Environment(Router.self) private var router
    private let feed = Feed<FlowRecords>.at("/api/workflows", every: .seconds(4))
    @AppStorage("showing.workflows") private var showing = Showing.picture
    @Local private var step: String?

    var body: some View {
        if arg == "new" {
            NewWorkflowPage()
        } else {
            list
        }
    }
    private var list: some View {
        let rows = feed.value?.workflows, chosen = rows?.first { $0.id == arg }
        return Group {
            if let rows, !rows.isEmpty {
                VStack(spacing: 0) {
                    if let error = feed.error { ProblemText(error).padding(8) }
                    if showing == .list { table(rows, chosen) }
                    else if let chosen { WorkflowGraphPage(flow: chosen, step: step, feed: feed, close: close).id(chosen.id) }
                    else { WorkflowChains(rows: rows) { id, picked in step = picked; select(id) } }
                }
            } else if rows == nil, feed.error == nil {
                Skeleton(label: "Loading workflows…")
            } else {
                Empty(feed.error ?? "No workflows yet. A workflow runs several steps on your agents, in order. Start one with New workflow.", symbol: "arrow.triangle.branch")
                    .frame(maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .following(feed)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                ShowingPicker(showing: $showing)
                Button("New workflow", systemImage: "plus") { router.open(.work, "workflows", "new") }.help("New workflow").keyboardShortcut("n")
            }
        }
    }
    private func select(_ id: String) { router.open(Route(.work, "workflows", id), replacing: true) }
    private func close() { router.open(Route(.work, "workflows"), replacing: true) }
    private func table(_ rows: [FlowRecord], _ chosen: FlowRecord?) -> some View {
        ListDetail(detailWidth: 440, showsDetail: chosen != nil) {
            WorkflowTable(rows: rows, selected: arg, narrow: chosen != nil) { step = nil; select($0) }
        } detail: {
            if let chosen { WorkflowDetail(flow: chosen, feed: feed, close: close).id(chosen.id) }
        }
    }
}

private struct WorkflowTable: View {
    let rows: [FlowRecord], selected: String, narrow: Bool, select: (String) -> Void
    @Local private var order: [KeyPathComparator<Row>] = []
    private struct Row: Identifiable {
        let flow: FlowRecord
        var id: String { flow.id }
        var title: String { flow.title }
        var state: String { flow.state }
        var done: Int { flow.finished }
        var due: String { flow.deadline ?? "" }
    }
    var body: some View {
        var sorted = rows.map(Row.init)
        sorted.sort(using: order)
        return Table(sorted, selection: Binding(get: { selected.isEmpty ? nil : selected }, set: { select($0 ?? "") }), sortOrder: $order) {
            TableColumn("Workflow", value: \.title) { Text($0.title).lineLimit(1).help($0.title) }.width(min: 140, ideal: 220)
            TableColumn("State", value: \.state) { StateLabel($0.state, label: FlowRecord.stateText($0.state)) }.width(min: 100, ideal: 130)
            TableColumn("Steps done", value: \.done) { Text("\($0.done) of \($0.flow.all.count)").monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }.width(min: 70, ideal: 80)
            TableColumn(narrow ? "" : "Due", value: \.due) { row in if !narrow { Text(row.flow.due).monospacedDigit() } }.width(narrow ? 1 : 110)
        }.alternatingRowBackgrounds(.disabled)
    }
}
