import SwiftUI

enum ExecutionMode: String, CaseIterable { case list = "List", graph = "Graph", evidence = "Evidence" }

/// The calls that belong to these tasks or messages, with every other call of the same traces. Port of relatedRuns in execution-flow.tsx.
func relatedRuns(_ runs: [Run], tasks: Set<String> = [], messages: Set<String> = []) -> [Run] {
    let seeds = runs.filter { ($0.taskId.map(tasks.contains) ?? false) || ($0.fleetJobId.map(tasks.contains) ?? false) || ($0.messageId.map(messages.contains) ?? false) }
    let traces = Set(seeds.compactMap(\.traceId)), ids = Set(seeds.map(\.id))
    return runs.filter { ids.contains($0.id) || ($0.traceId.map(traces.contains) ?? false) }
}

private func operationType(_ run: Run) -> String {
    if run.tool == "peer_responder" { return "Agent" }
    if run.tool == "peer_send" || run.tool == "peer_receive" { return "Transport" }
    if run.tool.hasPrefix("visual_") { return "Visual" }
    return ["jev_select", "jev_rank", "jev_classify", "jev_verify", "jev_semantic"].contains { run.tool.hasPrefix($0) } ? "Decision" : "Tool"
}
private func operationOwner(_ run: Run) -> String {
    let who = [run.agentId, run.responder, run.client, run.source].compactMap { $0 }.first { !$0.isEmpty } ?? "MCP"
    return [who, [run.device, run.peer].compactMap { $0 }.first { !$0.isEmpty }].compactMap { $0 }.joined(separator: " / ")
}
private func runNodes(_ runs: [Run]) -> [FlowNode] {
    let spans = Dictionary(runs.compactMap { run in run.traceId.flatMap { trace in run.spanId.map { (trace + "/" + $0, run.id) } } }) { $1 }
    return runs.map { run in
        let parents = run.parentSpanId.map { [spans[(run.traceId ?? "") + "/" + $0] ?? "Missing parent " + $0] } ?? []
        let detail = [run.ms.map(Words.duration) ?? "Duration unknown", run.outcome].compactMap { $0 }.joined(separator: " · ")
        return FlowNode(id: run.id, title: run.tool, owner: operationType(run) + " · " + operationOwner(run), state: run.shownStatus, detail: detail, parents: parents)
    }
}

/// The recorded calls of one piece of work: as a list with timing bars, as a graph, or as what was kept of each.
struct ExecutionView: View {
    let runs: [Run], mode: ExecutionMode
    @Environment(Router.self) private var router
    @Local private var query = ""
    @Local private var selected = ""

    var body: some View {
        if runs.isEmpty {
            Empty("No tool calls are linked to this yet. Calls made on another computer, or before linking was added, are not shown.", symbol: "point.3.connected.trianglepath.dotted")
        } else {
            let sorted = runs.sorted { ($0.started, $0.id) < ($1.started, $1.id) }
            let visible = sorted.filter(matches)
            let chosen = visible.first { $0.id == selected } ?? visible.first
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    header(sorted, visible)
                    if mode == .graph { graph(visible, chosen) } else { list(visible, chosen, RunAxis(sorted)) }
                    if let chosen { detail(chosen) }
                    Text("Calls recorded on this computer. Order in time does not show cause.").font(.caption).foregroundStyle(.secondary)
                }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
    private func matches(_ run: Run) -> Bool {
        query.isEmpty || [run.tool, run.agentId, run.responder, run.client, run.device, run.peer, run.shownStatus, run.traceId, run.taskId, run.fleetJobId, run.messageId]
            .map { $0 ?? "" }.joined(separator: " ").localizedCaseInsensitiveContains(query)
    }
    private func header(_ sorted: [Run], _ visible: [Run]) -> some View {
        let reported = visible.filter { $0.inputTokens != nil || $0.outputTokens != nil }.count
        let axis = RunAxis(sorted)
        var facts = [Words.many(visible.count, "recorded operation"), "\(reported)/\(visible.count) with token data"]
        if mode == .list { facts.append(Words.duration(axis.end - axis.start) + " recorded span") }
        return ViewThatFits(in: .horizontal) {
            HStack { Text(facts.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).monospacedDigit().lineLimit(1).fixedSize(); Spacer(); search.frame(width: 200) }
            VStack(alignment: .leading, spacing: 6) { Text(facts.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).monospacedDigit(); search }
        }
    }
    private var search: some View {
        TextField("Search operations", text: $query).textFieldStyle(.roundedBorder).accessibilityLabel("Search execution")
    }
    @ViewBuilder private func graph(_ visible: [Run], _ chosen: Run?) -> some View {
        Text("Observed parent spans").font(.caption).foregroundStyle(.secondary)
        FlowGraph(nodes: runNodes(visible), selected: chosen?.id) { selected = $0 }.frame(minHeight: 300)
    }
    private func list(_ visible: [Run], _ chosen: Run?, _ axis: RunAxis) -> some View {
        LazyVStack(spacing: 0) {
            if visible.isEmpty { Empty("No operations match this search.") }
            ForEach(visible) { run in
                Button { selected = run.id } label: { row(run, axis) }
                    .buttonStyle(.plain)
                    .background(.tint.opacity(chosen?.id == run.id ? 0.15 : 0), in: .rect(cornerRadius: 6))
                    .accessibilityAddTraits(chosen?.id == run.id ? .isSelected : [])
                Divider()
            }
        }.accessibilityLabel("Recorded operations")
    }
    private func row(_ run: Run, _ axis: RunAxis) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(Words.date(run.started).formatted(Date.VerbatimFormatStyle(format: "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits):\(second: .twoDigits)", timeZone: .current, calendar: .current)))
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary).help(Words.time(run.started))
            VStack(alignment: .leading, spacing: 3) {
                Text(run.tool).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).help(run.tool)
                let note = [operationType(run), operationOwner(run), run.outcome].compactMap { $0 }.joined(separator: " · ")
                Text(note).font(.caption).foregroundStyle(.secondary).lineLimit(1).help(note)
                if mode == .list { RunTimingBar(run: run, axis: axis) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            StateLabel(run.shownStatus)
            Text(run.ms.map(Words.duration) ?? "Unknown").font(.callout.monospacedDigit()).frame(minWidth: 64, alignment: .trailing)
        }.padding(.vertical, 6).padding(.horizontal, 6).contentShape(.rect)
    }
    private func detail(_ run: Run) -> some View {
        let tokens: String? = run.inputTokens == nil && run.outputTokens == nil ? nil : (run.inputTokens.map(Words.number) ?? "?") + " / " + (run.outputTokens.map(Words.number) ?? "?")
        let flow = [run.workflowId, run.workflowStepId].compactMap { $0 }.joined(separator: " / ")
        let missing = "Not recorded"
        // Some facts are expected of every call, so their absence is said; all others are only left out.
        return Panel("Operation") {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(run.tool).font(.callout.monospaced().bold()).lineLimit(1).truncationMode(.middle).help(run.tool)
                    Spacer()
                    Button("Full trace") { router.open(.activity, "calls", run.id) }.buttonStyle(.link)
                }
                CallFacts([("Type", operationType(run)), ("Trace", run.traceId ?? missing), ("Span", run.spanId), ("Parent", run.parentSpanId), ("Message", run.messageId),
                           ("Task", run.taskId ?? missing), ("Fleet job", run.fleetJobId), ("Agent", run.agentId ?? missing), ("Workflow / step", flow), ("Queue", HomeFormat.span(run.queueMs)),
                           ("Executor", HomeFormat.span(run.executionMs) ?? missing), ("Input / output", tokens ?? missing), ("Estimated Jev cost", run.estimatedJevUsd.map(Words.money)),
                           ("Transfer", HomeFormat.bytes(run.transferBytes)), ("Visual assets", run.visual?.assetHashes?.joined(separator: ", ")), ("Visual verdict", run.visual?.verdict), ("Error", run.errorType)])
                if mode == .evidence {
                    Text("Payload values are not retained in this log. Asset hashes identify recorded visual inputs, not downloadable files.").font(.callout).foregroundStyle(.secondary)
                }
            }
        }
    }
}
