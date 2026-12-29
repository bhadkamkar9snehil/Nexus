import SwiftUI

struct FlowNode: Identifiable, Hashable { var id: String, title: String, owner = "", state = "", detail = "", parents: [String] = [] }

/// Boxes joined by arrows from what comes first to what comes next, laid out in layers.
struct FlowGraph: View {
    let nodes: [FlowNode], selected: String?, select: (String) -> Void
    var caption = "Recorded dependency graph"
    @Local private var plan = FlowPlan()
    @Local private var zoom: CGFloat = 1
    @Local private var path = false
    @Local private var seen = CGRect.zero
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        Group {
            if nodes.isEmpty { Empty("No recorded nodes for this selection.", symbol: "point.3.connected.trianglepath.dotted") }
            else { graph }
        }
        .onChange(of: nodes, initial: true) { plan = FlowPlan(nodes) }
    }

    private var graph: some View {
        ScrollViewReader { scroll in
            VStack(spacing: 0) {
                tools(scroll)
                if let warning = plan.warning {
                    Label(warning, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Color.warningText).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 4)
                }
                canvas(scroll)
            }
        }
        .frame(minHeight: 200)
    }

    private func tools(_ scroll: ScrollViewProxy) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { counts; Spacer(minLength: 8); buttons }
            VStack(alignment: .leading, spacing: 4) { counts; buttons }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
    }
    private var counts: some View {
        Text("\(caption) · \(Words.many(nodes.count, "node")) · \(Words.many(plan.links, "link"))").font(.callout).foregroundStyle(.secondary).lineLimit(1)
    }
    private var buttons: some View {
        HStack(spacing: 6) {
            Toggle("Upstream path", isOn: $path).toggleStyle(.button)
            Button("Zoom out", systemImage: "minus.magnifyingglass") { zoom = max(0.2, zoom - 0.15) }.labelStyle(.iconOnly)
            Button("\(Int((zoom * 100).rounded()))%") { zoom = 1 }.monospacedDigit().accessibilityLabel("Actual size, now \(Int((zoom * 100).rounded())) percent")
            Button("Zoom in", systemImage: "plus.magnifyingglass") { zoom = min(2, zoom + 0.15) }.labelStyle(.iconOnly)
            Button("Fit") {
                guard seen.width > 0 else { return }
                zoom = max(0.2, min(1, (seen.width - 4) / plan.size.width, (seen.height - 4) / plan.size.height))
            }
        }.controlSize(.small).fixedSize()
    }

    private func canvas(_ scroll: ScrollViewProxy) -> some View {
        let related = path ? plan.upstream(of: selected) : []
        // With very many boxes only those near the visible part exist as views.
        let near = seen.insetBy(dx: -seen.width, dy: -seen.height)
        let shown = plan.boxes.count < 150 ? plan.boxes : plan.boxes.filter { near.intersects($0.frame.scaled(zoom)) || $0.id == selected }
        return ScrollView([.horizontal, .vertical]) {
            ZStack(alignment: .topLeading) {
                Canvas { context, _ in
                    context.scaleBy(x: zoom, y: zoom)
                    for edge in plan.edges {
                        let lit = related.contains(edge.from) && related.contains(edge.to)
                        DiagramPainter.draw(.line(edge.points, head: .arrow, tail: .none, style: DiagramStyle(fill: .none, stroke: lit ? .accent : .line, width: lit ? 2.2 : 1.1), smooth: true), in: &context)
                    }
                }
                .frame(width: plan.size.width * zoom, height: plan.size.height * zoom).accessibilityHidden(true)
                ForEach(shown) { box in
                    FlowBox(node: box.node, selected: box.id == selected, zoom: zoom) { focused = true; select(box.id) }
                        .frame(width: box.frame.width * zoom, height: box.frame.height * zoom)
                        .opacity(path && selected != nil && !related.contains(box.id) ? 0.35 : 1)
                        .id(box.id)
                        .padding(.leading, box.frame.minX * zoom).padding(.top, box.frame.minY * zoom)
                }
            }
            .background(GeometryReader { area in Color.clear.preference(key: FlowOrigin.self, value: area.frame(in: .named("flow")).origin) })
        }
        .defaultScrollAnchor(.topLeading)
        .coordinateSpace(name: "flow")
        .background(Color(nsColor: .underPageBackgroundColor).opacity(0.35))
        .background(GeometryReader { area in Color.clear.onAppear { seen.size = area.size }.onChange(of: area.size) { seen.size = area.size } })
        .onPreferenceChange(FlowOrigin.self) { origin in MainActor.assumeIsolated { seen.origin = CGPoint(x: -origin.x, y: -origin.y) } }
        .overlay(alignment: .bottomTrailing) { overview(scroll) }
        .focusable().focused($focused)
        .onMoveCommand { move($0, scroll) }
        .accessibilityElement(children: .contain).accessibilityLabel("Flow canvas")
    }

    /// Arrow keys walk the graph: left and right along the arrows, up and down within a column.
    private func move(_ direction: MoveCommandDirection, _ scroll: ScrollViewProxy) {
        guard let next = plan.neighbour(of: selected, direction) else { return }
        select(next)
        withAnimation(still ? nil : .easeOut(duration: 0.15)) { scroll.scrollTo(next, anchor: .center) }
    }

    /// A small map of a graph that does not fit; a click goes there.
    @ViewBuilder private func overview(_ scroll: ScrollViewProxy) -> some View {
        if plan.size.width * zoom > seen.width + 1 || plan.size.height * zoom > seen.height + 1, seen.width > 320, seen.height > 220 {
            let scale = min(150 / plan.size.width, 100 / plan.size.height)
            Canvas { context, _ in
                for box in plan.boxes { context.fill(Path(box.frame.scaled(scale)), with: .color(box.id == selected ? .accentColor : .secondary.opacity(0.5))) }
                let view = CGRect(x: seen.minX / zoom, y: seen.minY / zoom, width: seen.width / zoom, height: seen.height / zoom).intersection(CGRect(origin: .zero, size: plan.size))
                context.stroke(Path(view.scaled(scale)), with: .color(.primary), lineWidth: 1)
            }
            .frame(width: max(plan.size.width * scale, 8), height: max(plan.size.height * scale, 8))
            .padding(4).background(.background, in: .rect(cornerRadius: 6)).overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
            .onTapGesture { at in
                let target = CGPoint(x: (at.x - 4) / scale, y: (at.y - 4) / scale)
                if let box = plan.boxes.min(by: { $0.frame.center.distance(target) < $1.frame.center.distance(target) }) { scroll.scrollTo(box.id, anchor: .center) }
            }
            .padding(10)
            .accessibilityLabel("Flow overview").accessibilityHidden(true)
        }
    }
}

private struct FlowOrigin: PreferenceKey {
    static let defaultValue = CGPoint.zero
    static func reduce(value: inout CGPoint, nextValue: () -> CGPoint) { value = nextValue() }
}

private struct FlowBox: View {
    let node: FlowNode, selected: Bool, zoom: CGFloat, action: () -> Void
    var body: some View {
        let tone = Words.tone(node.state)
        let words: Color = tone == .warning ? .warningText : tone == .danger ? .dangerText : .secondary
        let edge: Color = selected ? .accentColor : .primary.opacity(0.18)
        let owner: String = node.owner.isEmpty ? "Unassigned" : node.owner
        let said: [String] = [node.title, owner, Words.plain(node.state), node.detail].filter { !$0.isEmpty }
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2 * zoom) {
                Text(node.title).font(.system(size: 13 * zoom, weight: .semibold))
                Text(owner).font(.system(size: 12 * zoom)).foregroundStyle(.secondary)
                HStack(spacing: 5 * zoom) {
                    Circle().fill(tone.color).frame(width: 7 * zoom, height: 7 * zoom)
                    Text(Words.plain(node.state)).foregroundStyle(words)
                    Spacer(minLength: 4)
                    Text(node.detail).foregroundStyle(.secondary)
                }.font(.system(size: 11 * zoom))
            }
            .lineLimit(1)
            .padding(.horizontal, 10 * zoom)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(Color(nsColor: .controlBackgroundColor), in: .rect(cornerRadius: 8 * zoom))
            .overlay(RoundedRectangle(cornerRadius: 8 * zoom).stroke(edge, lineWidth: selected ? 2 : 1))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(said.joined(separator: "\n"))
        .accessibilityLabel(said.joined(separator: ", "))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Where everything is, worked out once for each set of nodes.
private struct FlowPlan {
    struct Box: Identifiable { var node: FlowNode, frame: CGRect; var id: String { node.id } }
    struct Edge { var from: String, to: String, points: [CGPoint] }
    var boxes: [Box] = []
    var edges: [Edge] = []
    var size = CGSize(width: 240, height: 110)
    var links = 0
    var warning: String?
    private static let box = CGSize(width: 208, height: 70), margin: CGFloat = 16

    init() {}
    init(_ nodes: [FlowNode]) {
        // Two records with one id would be one box twice.
        var index: [String: Int] = [:]
        var unique: [FlowNode] = []
        for node in nodes where index[node.id] == nil { index[node.id] = unique.count; unique.append(node) }
        var pairs: [LayeredEdge] = []
        var missing = 0
        for (to, node) in unique.enumerated() {
            for parent in node.parents { if let from = index[parent] { pairs.append(LayeredEdge(from: from, to: to)) } else { missing += 1 } }
        }
        let result = Layered.layout(sizes: unique.map { _ in Self.box }, edges: pairs, direction: .right, gap: 20, layerGap: 44)
        let shift = CGPoint(x: Self.margin, y: Self.margin)
        boxes = zip(unique, result.centers).map { node, center in
            Box(node: node, frame: CGRect(x: center.x - Self.box.width / 2 + Self.margin, y: center.y - Self.box.height / 2 + Self.margin, width: Self.box.width, height: Self.box.height))
        }
        edges = zip(pairs, result.routes).compactMap { pair, route in
            guard route.count > 1 else { return nil }
            var points = route.map { $0 + shift }
            // An arrow leaves and enters at the sides of the boxes.
            let start = points[0], end = points[points.count - 1], next = points[1], before = points[points.count - 2]
            points[0].x = start.x + (next.x >= start.x ? 1 : -1) * Self.box.width / 2
            points[points.count - 1].x = end.x + (before.x > end.x ? 1 : -1) * (Self.box.width / 2 + 2)
            if points.count == 2 {
                let mid = (points[0].x + points[1].x) / 2
                points = [points[0], CGPoint(x: mid, y: points[0].y), CGPoint(x: mid, y: points[1].y), points[1]]
            }
            return Edge(from: unique[pair.from].id, to: unique[pair.to].id, points: points)
        }
        links = pairs.count
        size = CGSize(width: max(240, result.size.width + Self.margin * 2), height: max(110, result.size.height + Self.margin * 2))
        let notes = [missing > 0 ? "\(Words.many(missing, "parent link")) outside the available records." : nil, result.circular || pairs.contains { $0.from == $0.to } ? "Some recorded links go in a circle." : nil]
        warning = notes.compactMap { $0 }.isEmpty ? nil : notes.compactMap { $0 }.joined(separator: " ")
    }

    /// The selected box and everything that leads to it.
    func upstream(of id: String?) -> Set<String> {
        guard let id else { return [] }
        let parents = Dictionary(grouping: edges, by: \.to)
        var out: Set = [id], queue = [id]
        while let next = queue.popLast() { for edge in parents[next] ?? [] where out.insert(edge.from).inserted { queue.append(edge.from) } }
        return out
    }
    func neighbour(of id: String?, _ direction: MoveCommandDirection) -> String? {
        guard let here = boxes.first(where: { $0.id == id }) else { return boxes.first?.id }
        let from = here.frame.center
        let candidates = boxes.filter { box in
            let at = box.frame.center
            return switch direction {
            case .left: at.x < from.x - 1
            case .right: at.x > from.x + 1
            case .up: abs(at.x - from.x) <= 1 && at.y < from.y
            case .down: abs(at.x - from.x) <= 1 && at.y > from.y
            @unknown default: false
            }
        }
        // Linked boxes first, then the nearest one.
        let linked = Set(edges.compactMap { $0.from == here.id ? $0.to : $0.to == here.id ? $0.from : nil })
        return candidates.min { (linked.contains($0.id) ? 0 : 1, $0.frame.center.distance(from)) < (linked.contains($1.id) ? 0 : 1, $1.frame.center.distance(from)) }?.id
    }
}

private extension CGRect { func scaled(_ by: CGFloat) -> CGRect { CGRect(x: minX * by, y: minY * by, width: width * by, height: height * by) } }
private extension CGPoint { func distance(_ other: CGPoint) -> CGFloat { hypot(x - other.x, y - other.y) } }
