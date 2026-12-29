// The workflows as chains of their steps, and one workflow's steps as a large graph beside its decisions.
import SwiftUI

/// Where each step sits: after the steps it waits for, steps that can run together under each other.
private func chainColumns(_ steps: [FlowStepRecord]) -> [[FlowStepRecord]] {
    let byId = Dictionary(steps.map { ($0.id, $0) }) { a, _ in a }
    var depth: [String: Int] = [:]
    func level(_ id: String, _ seen: Set<String>) -> Int {
        if let known = depth[id] { return known }
        let parents = (byId[id]?.dependsOn ?? []).filter { byId[$0] != nil && !seen.contains($0) }
        let value = parents.map { level($0, seen.union([id])) + 1 }.max() ?? 0
        depth[id] = value
        return value
    }
    var columns: [[FlowStepRecord]] = []
    for step in steps {
        let at = level(step.id, [])
        while columns.count <= at { columns.append([]) }
        columns[at].append(step)
    }
    return columns
}

private struct StepChain: View {
    let steps: [FlowStepRecord], open: (String) -> Void
    private static let size = CGSize(width: 118, height: 22), gap: CGFloat = 26, line: CGFloat = 28

    var body: some View {
        let columns = chainColumns(steps)
        var frames: [String: CGRect] = [:]
        for (x, column) in columns.enumerated() {
            for (y, step) in column.enumerated() { frames[step.id] = CGRect(origin: CGPoint(x: CGFloat(x) * (Self.size.width + Self.gap), y: CGFloat(y) * Self.line), size: Self.size) }
        }
        let height = CGFloat(columns.map(\.count).max() ?? 1) * Self.line - (Self.line - Self.size.height)
        let width = CGFloat(columns.count) * (Self.size.width + Self.gap) - Self.gap
        return ScrollView(.horizontal) {
            ZStack(alignment: .topLeading) {
                Canvas { context, _ in
                    for step in steps {
                        for parent in step.dependsOn ?? [] {
                            guard let a = frames[parent], let b = frames[step.id] else { continue }
                            let start = CGPoint(x: a.maxX, y: a.midY), end = CGPoint(x: b.minX, y: b.midY), bend = end.x - Self.gap / 2
                            var path = Path()
                            path.move(to: start); path.addLine(to: CGPoint(x: bend, y: start.y)); path.addLine(to: CGPoint(x: bend, y: end.y)); path.addLine(to: end)
                            path.move(to: CGPoint(x: end.x - 4, y: end.y - 3)); path.addLine(to: end); path.addLine(to: CGPoint(x: end.x - 4, y: end.y + 3))
                            context.stroke(path, with: .color(.secondary), lineWidth: 1)
                        }
                    }
                }.frame(width: width, height: height).accessibilityHidden(true)
                ForEach(steps) { step in
                    if let frame = frames[step.id] { node(step).offset(x: frame.minX, y: frame.minY) }
                }
            }.frame(width: width, height: height, alignment: .topLeading)
        }
    }
    private func node(_ step: FlowStepRecord) -> some View {
        let mark = Mark(state: step.state), state = FlowRecord.stateText(step.state)
        return Button { open(step.id) } label: {
            HStack(spacing: 4) {
                Image(systemName: mark.symbol).font(.system(size: 8, weight: .bold)).accessibilityHidden(true)
                Text(Words.plain(step.id)).font(.caption).lineLimit(1).truncationMode(.middle)
            }
            .frame(width: Self.size.width, height: Self.size.height)
            .background(mark.color.opacity(0.28), in: .rect(cornerRadius: 5))
            .contentShape(.rect)
        }
        .buttonStyle(.plain).help("\(step.id): \(state)\n\(step.goal ?? "")").accessibilityLabel("\(step.id), \(state)")
    }
}

private func flowFinding(_ rows: [FlowRecord]) -> String {
    let waiting = rows.filter { flow in flow.all.contains { Mark(state: $0.state) == .waiting } }
    if waiting.count == 1 { return "\(waiting[0].title) needs you" }
    if !waiting.isEmpty { return "\(waiting.count) workflows need you" }
    let open = rows.filter { !$0.over }.count
    if open > 0 { return "\(Words.many(open, "workflow")) under way; nothing needs you" }
    return rows.count == 1 ? "The one workflow is over" : "All \(rows.count) workflows are over"
}

struct WorkflowChains: View {
    let rows: [FlowRecord], select: (String, String?) -> Void
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                PictureTitle(flowFinding(rows)).padding(.bottom, 10)
                MarkLegend().padding(.bottom, 6)
                ForEach(rows) { flow in
                    VStack(alignment: .leading, spacing: 6) {
                        Button { select(flow.id, nil) } label: {
                            HStack(spacing: 10) {
                                Text(flow.title).fontWeight(.medium).lineLimit(1).help(flow.title)
                                StateLabel(flow.state, label: FlowRecord.stateText(flow.state))
                                Spacer(minLength: 8)
                                Text("\(flow.finished) of \(flow.all.count) steps" + (flow.due.isEmpty || flow.over ? "" : " · due " + flow.due)).font(.callout).monospacedDigit().foregroundStyle(.secondary).lineLimit(1)
                                Image(systemName: "chevron.forward").font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
                            }.contentShape(.rect)
                        }.buttonStyle(.plain)
                        StepChain(steps: flow.all) { select(flow.id, $0) }
                    }.padding(.vertical, 12).accessibilityElement(children: .contain).accessibilityLabel(flow.title)
                    Divider()
                }
            }.padding(16)
        }.accessibilityLabel("Workflows")
    }
}

/// One workflow: its graph large, the steps and decisions beside it, or below it in a narrow window.
struct WorkflowGraphPage: View {
    let flow: FlowRecord, feed: Feed<FlowRecords>, close: () -> Void
    @Local private var focus: String?
    init(flow: FlowRecord, step: String?, feed: Feed<FlowRecords>, close: @escaping () -> Void) {
        self.flow = flow; self.feed = feed; self.close = close
        _focus = Local(wrappedValue: step ?? flow.all.first { Mark(state: $0.state) == .waiting }?.id)
    }

    var body: some View {
        let nodes = flow.all.map { step in
            FlowNode(id: step.id, title: Words.plain(step.id), owner: step.targetUsed ?? step.target ?? "Automatic", state: step.state, detail: Words.plain(step.kind ?? "Task"), parents: step.dependsOn ?? [])
        }
        let graph = FlowGraph(nodes: nodes, selected: focus) { focus = $0 }
        // Clipped so that a scrolled step does not show behind the toolbar.
        let detail = WorkflowDetail(flow: flow, feed: feed, focus: focus, close: close).clipped()
        GeometryReader { space in
            if space.size.width >= 760 {
                HStack(spacing: 0) { graph.frame(maxWidth: .infinity, maxHeight: .infinity); Divider(); detail.frame(width: 380) }
            } else {
                VStack(spacing: 0) { graph.frame(height: min(220, space.size.height * 0.4)); Divider(); detail }
            }
        }
    }
}
