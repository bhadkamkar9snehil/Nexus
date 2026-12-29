// The pictures of the tasks: board, timeline and dependencies, and the list of what proves each.
import SwiftUI

private struct TaskLane { let title: String; let holds: (WorkItem) -> Bool }
/// What needs a person comes first.
@MainActor private let taskLanes = [
    TaskLane(title: "Needs you") { $0.needsPerson },
    TaskLane(title: "Running") { $0.state == "running" },
    TaskLane(title: "Queued") { !$0.ended && !$0.needsPerson && $0.state != "running" },
    TaskLane(title: "Done") { $0.ended && !$0.needsPerson },
]

/// The one sentence above a picture of tasks.
func taskFinding(_ items: [WorkItem]) -> String {
    let need = items.filter(\.needsPerson).count, running = items.filter { $0.state == "running" }.count
    let queued = items.filter { !$0.ended && !$0.needsPerson && $0.state != "running" }.count
    let others = [running > 0 ? "\(running) running" : nil, queued > 0 ? "\(queued) queued" : nil].compactMap { $0 }.joined(separator: ", ")
    if need > 0 { return "\(Words.many(need, "task")) \(need == 1 ? "needs" : "need") you" + (others.isEmpty ? "" : "; " + others) }
    if !others.isEmpty { return others.prefix(1).uppercased() + others.dropFirst() + "; nothing needs you" }
    return items.count == 1 ? "The one task is finished" : "All \(items.count) tasks are finished"
}

struct TaskBoard: View {
    let items: [WorkItem], selected: String, select: (String) -> Void
    var body: some View {
        GeometryReader { space in
            let width = max(200, (space.size.width - 32 - 36) / 4)
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(taskLanes, id: \.title) { lane in
                        let cards = items.filter(lane.holds).sorted { ($0.when ?? 0) > ($1.when ?? 0) }
                        VStack(alignment: .leading, spacing: 8) {
                            HStack { Text(lane.title).font(.headline); Text("\(cards.count)").monospacedDigit().foregroundStyle(.secondary) }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                            ScrollView {
                                LazyVStack(spacing: 6) {
                                    ForEach(cards) { card($0) }
                                    if cards.isEmpty { Text("Nothing here").font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
                                }
                            }
                        }.frame(width: width).accessibilityElement(children: .contain).accessibilityLabel(lane.title)
                    }
                }.padding(16)
            }
        }.accessibilityLabel("Task board")
    }
    private func card(_ item: WorkItem) -> some View {
        let age = item.when.map(ago), due = item.ended ? nil : item.deadline.map { "due " + $0.formatted(.dateTime.month(.abbreviated).day().hour().minute()) }
        return Button { select(item.id) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.name).lineLimit(2).help(item.goal)
                Text(item.shortAgent + " · " + item.project).font(.caption).foregroundStyle(.secondary).lineLimit(1).help(item.agent + " · " + item.project)
                StateLabel(item.state)
                if age != nil || due != nil { Text([age, due].compactMap { $0 }.joined(separator: " · ")).font(.caption).monospacedDigit().foregroundStyle(.secondary).lineLimit(1) }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(10)
                .background(item.needsPerson ? Color.markWaiting.opacity(0.1) : Color.group, in: .rect(cornerRadius: 8))
                .overlay { if selected == item.id { RoundedRectangle(cornerRadius: 8).strokeBorder(.tint, lineWidth: 2) } }
                .contentShape(.rect)
        }.buttonStyle(.plain).accessibilityAddTraits(selected == item.id ? .isSelected : [])
    }
}

struct TaskDependencies: View {
    let items: [WorkItem], workflows: [Workflow], selected: String, select: (String) -> Void
    @Local private var picked = ""
    var body: some View {
        let own = items.first { $0.id == selected }?.workflow?.id
        let graph = picked == "single" ? nil : workflows.first { $0.id == (picked.isEmpty ? own ?? "" : picked) } ?? workflows.first
        let shown = items.filter { graph == nil ? $0.workflow == nil : $0.workflow?.id == graph?.id }
        let nodes = shown.map { item in
            FlowNode(id: item.id, title: item.name, owner: item.agent, state: item.state, detail: Words.plain(item.kind),
                     parents: (item.step?.dependsOn ?? []).map { (item.workflow?.id ?? "") + "/" + $0 })
        }
        let finding = shown.isEmpty ? "No tasks outside a workflow" : (graph.map { $0.title + ": " } ?? "Outside workflows: ")
            + "\(shown.filter { $0.ended && !$0.needsPerson }.count) of \(shown.count) done" + (shown.contains(where: \.needsPerson) ? ", \(shown.filter(\.needsPerson).count) need you" : "")
        return VStack(alignment: .leading, spacing: 0) {
            PictureTitle(finding).padding([.horizontal, .top], 16)
            HStack {
                Picker("Workflow", selection: Binding(get: { graph?.id ?? "single" }, set: { picked = $0 })) {
                    ForEach(workflows) { Text($0.title).lineLimit(1).tag($0.id) }
                    Text("Tasks outside a workflow").tag("single")
                }.frame(maxWidth: 360, alignment: .leading)
                Spacer()
                Text("Arrows point to what comes next").font(.caption).foregroundStyle(.secondary)
            }.padding(.horizontal, 16).padding(.vertical, 10)
            FlowGraph(nodes: nodes, selected: selected.isEmpty ? nil : selected, select: select).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// When a task ran: from its start to its last change, or to now while it runs. Nil when no time was recorded.
func taskSpan(_ item: WorkItem) -> Span? {
    let start = item.step?.startedAt ?? item.job?.createdAt, running = item.state == "running"
    guard let from = start ?? item.when else { return nil }
    let to: Double? = running ? nil : start == nil ? from : item.when ?? from
    let times = running ? "since " + Words.time(from) : to == from ? Words.time(from) : Words.time(from) + " to " + Words.time(to ?? from)
    return Span(id: item.id, from: from, to: to, mark: Mark(state: item.state), label: "\(item.name), \(Words.plain(item.state)), \(times)")
}

struct TaskTimeline: View {
    let items: [WorkItem], selected: String, select: (String) -> Void, pick: (ClosedRange<Double>) -> Void
    /// One old task would squeeze today's into a few pixels, so the last day comes first.
    @Local private var everything = false

    var body: some View {
        let now = Date.now.timeIntervalSince1970 * 1000
        let timed = items.compactMap { item in taskSpan(item).map { (item: item, span: $0) } }
        let recent = timed.filter { ($0.span.to ?? now) >= now - 86_400_000 }
        let shown = everything || recent.isEmpty ? timed : recent
        let lanes = Dictionary(grouping: shown, by: \.item.agent).sorted { $0.key < $1.key }
            .map { SpanLane(id: $0.key, title: $0.value[0].item.agentAndComputer, spans: $0.value.map(\.span)) }
        let untimed = items.count - timed.count, older = timed.count - recent.count
        // What waits for a person is never left out without saying so.
        let waiting = timed.filter { $0.item.needsPerson && ($0.span.to ?? now) < now - 86_400_000 }.count
        let window = spanWindow(lanes, now: now)
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                MarkLegend()
                if !recent.isEmpty, older > 0 {
                    HStack(spacing: 8) {
                        Text(everything ? "All times" : "Last 24 hours; \(Words.many(older, "older task")) not shown" + (waiting > 0 ? ", \(waiting) of them \(waiting == 1 ? "needs" : "need") you" : "")).font(.callout).foregroundStyle(.secondary)
                        Button(everything ? "Show the last 24 hours" : "Show all times") { everything.toggle() }
                    }
                }
                SpanChart(lanes: lanes, from: max(window.from, everything || recent.isEmpty ? 0 : now - 86_400_000), to: window.to, now: now, selected: selected.isEmpty ? nil : selected, select: select, pick: pick)
                if untimed > 0 { Text("\(Words.many(untimed, "task")) without a recorded time \(untimed == 1 ? "is" : "are") only in the list.").font(.caption).foregroundStyle(.secondary) }
                Text("Drag across the chart to show only that time.").font(.caption).foregroundStyle(.secondary)
            }.padding(16)
        }.accessibilityLabel("Task timeline")
    }
}

struct TaskEvidence: View {
    let items: [WorkItem], selected: String, select: (String) -> Void
    var body: some View {
        List(selection: Binding(get: { selected.isEmpty ? nil : selected }, set: { select($0 ?? "") })) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 3) {
                    HStack { Text(item.name).fontWeight(.medium).lineLimit(1).help(item.goal); Spacer(minLength: 8); StateLabel(item.state) }
                    Text(Self.summary(item)).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                }.padding(.vertical, 2).tag(item.id)
            }
        }
        .overlay { if items.isEmpty { Empty("No tasks here.") } }
    }
    private static func summary(_ item: WorkItem) -> String {
        let references = item.step?.handoff?.evidence?.count ?? 0
        let parts = [item.step?.ciEvidence != nil ? "Pipeline" : nil, references > 0 ? Words.many(references, "reference") : nil,
                     item.step?.reviewEvidence?.isEmpty == false ? "Review" : nil, item.result != nil ? "Agent result" : nil].compactMap { $0 }
        return parts.isEmpty ? "No evidence yet" : parts.joined(separator: " · ")
    }
}
