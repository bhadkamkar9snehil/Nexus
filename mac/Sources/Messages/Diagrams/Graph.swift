// Flowcharts, state, class and entity diagrams are all boxes, arrows and groups. This lays them out and draws them.
import SwiftUI

struct GraphNode: Sendable {
    var id: String, text: String, shape: DiagramShape = .rect
    /// Members of a class or attributes of an entity, one list per compartment.
    var sections: [[String]] = []
    var group: String?
    var style = DiagramStyle()
}
struct GraphEdge: Sendable {
    var from: String, to: String, label = ""
    var dashed = false, thick = false, hidden = false
    var head: DiagramHead = .arrow, tail: DiagramHead = .none
    var fromText = "", toText = ""
}
struct GraphGroup: Sendable { var id: String, title: String, parent: String?, direction: LayerDirection? }
struct GraphSpec: Sendable {
    var direction = LayerDirection.down
    var nodes: [GraphNode] = []
    var edges: [GraphEdge] = []
    var groups: [GraphGroup] = []
    private var index: [String: Int] = [:]

    /// Adds a box the first time its name appears, and returns where it is.
    @discardableResult mutating func node(_ id: String, text: String? = nil, shape: DiagramShape? = nil, group: String? = nil) -> Int {
        if let at = index[id] {
            if let text { nodes[at].text = text }
            if let shape { nodes[at].shape = shape }
            if let group, nodes[at].group == nil { nodes[at].group = group }
            return at
        }
        index[id] = nodes.count
        nodes.append(GraphNode(id: id, text: text ?? id, shape: shape ?? .rect, group: group))
        return nodes.count - 1
    }
    func position(_ id: String) -> Int? { index[id] }
}

struct GraphDrawing {
    private static let limit = (nodes: 220, edges: 320, groups: 40)
    private let spec: GraphSpec
    private var sizes: [String: CGSize] = [:]
    private var frames: [String: CGRect] = [:]
    private var routes: [Int: (points: [CGPoint], label: CGPoint?)] = [:]
    private var parents: [String: String] = [:]

    static func scene(_ spec: GraphSpec, kind: String) throws -> DiagramScene {
        guard spec.nodes.count <= limit.nodes, spec.edges.count <= limit.edges, spec.groups.count <= limit.groups else { throw DiagramProblem.tooLarge }
        guard !spec.nodes.isEmpty || !spec.groups.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has nothing to show.") }
        var drawing = GraphDrawing(spec: spec)
        return drawing.draw(kind: kind)
    }
    private init(spec: GraphSpec) {
        self.spec = spec
        for node in spec.nodes { parents[node.id] = node.group; sizes[node.id] = Self.size(node) }
        // A group and a box may share a name; the group is then meant.
        for group in spec.groups { parents[group.id] = group.parent }
    }

    static func size(_ node: GraphNode) -> CGSize {
        if !node.sections.isEmpty {
            var width = DiagramText.measure(node.text, size: 13, weight: .semibold).width
            var height = DiagramText.measure(node.text, size: 13).height + 12
            for section in node.sections {
                let text = section.joined(separator: "\n"), size = DiagramText.measure(text, size: 11, mono: true)
                width = max(width, size.width); height += (section.isEmpty ? 6 : size.height + 8)
            }
            return CGSize(width: max(90, width + 22), height: height)
        }
        let text = DiagramText.measure(node.text)
        var width = max(48, text.width + 26), height = max(34, text.height + 16)
        switch node.shape {
        case .diamond: width = text.width + text.height + 36; height = max(44, (text.height + 16) * 1.5); width = max(width, height)
        case .circle, .doubleCircle: width = max(width, height) + 4; height = width
        case .dot, .ringDot: width = 16; height = 16
        case .bar: width = 70; height = 8
        case .hexagon, .parallelogram, .parallelogramBack, .trapezoid, .trapezoidBack, .flag: width += 26
        case .subroutine: width += 14
        case .cylinder: height += 14
        case .stadium: width += 10
        default: break
        }
        return CGSize(width: width, height: height)
    }

    /// The box itself and every group around it, innermost first.
    private func chain(_ id: String) -> [String] {
        var out = [id]
        while let parent = parents[out.last!], !out.contains(parent), out.count < 20 { out.append(parent) }
        return out
    }
    /// Where an edge is laid out: the innermost group around both ends, and which child of it holds each end.
    private func level(_ edge: GraphEdge) -> (group: String?, from: String, to: String) {
        let a = chain(edge.from), b = chain(edge.to)
        for (position, group) in a.enumerated().dropFirst() {
            if let other = b.firstIndex(of: group), other > 0 { return (group, a[position - 1], b[other - 1]) }
        }
        return (nil, a.last!, b.last!)
    }

    private struct Level { var size: CGSize, frames: [String: CGRect], routes: [Int: (points: [CGPoint], label: CGPoint?)] }

    private func layout(_ group: String?, direction: LayerDirection, depth: Int) -> Level {
        var members: [String] = [], inner: [String: Level] = [:]
        var size: [CGSize] = []
        for node in spec.nodes where node.group == group && !spec.groups.contains(where: { $0.id == node.id }) {
            members.append(node.id)
            var box = sizes[node.id] ?? .zero
            // Room for an arrow back to itself: above the box when arrows run sideways, else at its right.
            if let loop = spec.edges.first(where: { $0.from == node.id && $0.to == node.id }) {
                if direction.sideways { box.height += 2 * (30 + (loop.label.isEmpty ? 0 : DiagramText.lineHeight(11))) }
                else { box.width += 2 * (34 + DiagramText.measure(loop.label, size: 11).width) }
            }
            size.append(box)
        }
        for child in spec.groups where child.parent == group && depth < 8 {
            // As in Mermaid, a group only keeps its own direction when no arrow leaves it.
            let crossed = spec.edges.contains { chain($0.from).dropFirst().contains(child.id) != chain($0.to).dropFirst().contains(child.id) }
            let level = layout(child.id, direction: crossed ? direction : child.direction ?? direction, depth: depth + 1)
            inner[child.id] = level
            members.append(child.id)
            size.append(CGSize(width: max(level.size.width + 24, DiagramText.measure(child.title, size: 12, weight: .semibold).width + 24), height: level.size.height + 40))
        }
        let position = Dictionary(members.enumerated().map { ($1, $0) }) { a, _ in a }
        var edges: [LayeredEdge] = [], source: [Int] = []
        for (index, edge) in spec.edges.enumerated() {
            let level = level(edge)
            guard level.group == group, let a = position[level.from], let b = position[level.to], a != b else { continue }
            let label = edge.label.isEmpty || edge.hidden ? nil : DiagramText.measure(edge.label, size: 11)
            edges.append(LayeredEdge(from: a, to: b, label: label.map { CGSize(width: $0.width + 10, height: $0.height + 4) }))
            source.append(index)
        }
        let result = Layered.layout(sizes: size, edges: edges, direction: direction)
        var out = Level(size: result.size, frames: [:], routes: [:])
        for (index, id) in members.enumerated() {
            let center = result.centers[index]
            var box = size[index]
            if inner[id] == nil { box = sizes[id] ?? .zero }
            let frame = CGRect(x: center.x - box.width / 2, y: center.y - box.height / 2, width: box.width, height: box.height)
            out.frames[id] = frame
            if let child = inner[id] {
                let shift = CGPoint(x: frame.midX - child.size.width / 2, y: frame.minY + 28)
                for (name, inside) in child.frames { out.frames[name] = inside.offsetBy(dx: shift.x, dy: shift.y) }
                for (edge, route) in child.routes { out.routes[edge] = (route.points.map { $0 + shift }, route.label.map { $0 + shift }) }
            }
        }
        for (index, edge) in source.enumerated() { out.routes[edge] = (result.routes[index], result.labels[index]) }
        return out
    }

    private mutating func draw(kind: String) -> DiagramScene {
        let all = layout(nil, direction: spec.direction, depth: 0)
        frames = all.frames; routes = all.routes
        var scene = DiagramScene()
        for group in spec.groups {
            guard let frame = frames[group.id] else { continue }
            scene.box(.round, frame, DiagramStyle(fill: .group, stroke: .line, dashed: true, width: 1))
            scene.text(group.title, CGPoint(x: frame.midX, y: frame.minY + 7), size: 12, weight: .semibold, paint: .faint, anchor: .top)
        }
        var words: [(String, CGPoint)] = []
        var pairs: [String: Int] = [:]
        for (index, edge) in spec.edges.enumerated() where !edge.hidden {
            guard let from = frames[edge.from], let to = frames[edge.to] else { continue }
            let style = DiagramStyle(fill: .none, stroke: .line, dashed: edge.dashed, width: edge.thick ? 2.6 : 1.2)
            if edge.from == edge.to {
                let above = spec.direction.sideways
                let points = above
                    ? [CGPoint(x: from.midX - 10, y: from.minY), CGPoint(x: from.midX - 20, y: from.minY - 28), CGPoint(x: from.midX + 20, y: from.minY - 28), CGPoint(x: from.midX + 10, y: from.minY)]
                    : [CGPoint(x: from.maxX, y: from.midY - 8), CGPoint(x: from.maxX + 30, y: from.midY - 18), CGPoint(x: from.maxX + 30, y: from.midY + 18), CGPoint(x: from.maxX, y: from.midY + 8)]
                scene.line(points, head: edge.head, tail: edge.tail, style: style, smooth: true)
                if !edge.label.isEmpty {
                    let size = DiagramText.measure(edge.label, size: 11)
                    words.append((edge.label, above ? CGPoint(x: from.midX, y: from.minY - 30 - size.height / 2) : CGPoint(x: from.maxX + 34 + size.width / 2, y: from.midY)))
                }
                continue
            }
            var points = routes[index]?.points ?? [from.center, to.center]
            if points.count < 2 { points = [from.center, to.center] }
            points[0] = from.center; points[points.count - 1] = to.center
            // Two arrows between the same boxes bend apart.
            let pair = [edge.from, edge.to].sorted().joined(separator: "\u{1}")
            let twin = pairs[pair, default: 0]
            pairs[pair] = twin + 1
            if twin > 0, points.count == 2 {
                let a = points[0], b = points[1], length = max(hypot(b.x - a.x, b.y - a.y), 1), bend = CGFloat((twin + 1) / 2 * (twin % 2 == 0 ? -1 : 1)) * 26
                points.insert(CGPoint(x: (a.x + b.x) / 2 - (b.y - a.y) / length * bend, y: (a.y + b.y) / 2 + (b.x - a.x) / length * bend), at: 1)
            }
            points[0] = clip(edge.from, from, toward: points[1])
            points[points.count - 1] = clip(edge.to, to, toward: points[points.count - 2])
            scene.line(points, head: edge.head, tail: edge.tail, style: style, smooth: true)
            if !edge.label.isEmpty {
                words.append((edge.label, routes[index]?.label ?? CGPoint(x: (points[0].x + points[points.count - 1].x) / 2, y: (points[0].y + points[points.count - 1].y) / 2)))
            }
            for (text, at, next) in [(edge.fromText, points[0], points[1]), (edge.toText, points[points.count - 1], points[points.count - 2])] where !text.isEmpty {
                let length = max(hypot(next.x - at.x, next.y - at.y), 1), dx = (next.x - at.x) / length, dy = (next.y - at.y) / length
                words.append((text, CGPoint(x: at.x + dx * 16 - dy * 12, y: at.y + dy * 16 + dx * 12)))
            }
        }
        for node in spec.nodes { if let frame = frames[node.id], !spec.groups.contains(where: { $0.id == node.id }) { draw(node, frame, &scene) } }
        for (text, at) in words {
            let size = DiagramText.measure(text, size: 11)
            scene.box(.rect, CGRect(x: at.x - size.width / 2 - 3, y: at.y - size.height / 2 - 1, width: size.width + 6, height: size.height + 2), DiagramStyle(fill: .paper, stroke: .none))
            scene.text(text, at, size: 11, paint: .text)
        }
        scene.spoken = spoken(kind)
        return scene.fitted()
    }

    private func draw(_ node: GraphNode, _ frame: CGRect, _ scene: inout DiagramScene) {
        scene.box(node.shape, frame, node.style)
        if node.shape == .dot || node.shape == .ringDot || node.shape == .bar { return }
        guard !node.sections.isEmpty else { scene.text(node.text, frame.center, paint: node.style.ink); return }
        var y = frame.minY + 6
        scene.text(node.text, CGPoint(x: frame.midX, y: y), size: 13, weight: .semibold, paint: node.style.ink, anchor: .top)
        y += DiagramText.measure(node.text, size: 13).height + 6
        for section in node.sections {
            scene.line([CGPoint(x: frame.minX, y: y), CGPoint(x: frame.maxX, y: y)])
            for (row, line) in section.enumerated() {
                scene.text(line, CGPoint(x: frame.minX + 11, y: y + 4 + CGFloat(row) * DiagramText.lineHeight(11)), size: 11, paint: node.style.ink, anchor: .topLeading, mono: true)
            }
            y += section.isEmpty ? 6 : CGFloat(section.count) * DiagramText.lineHeight(11) + 8
        }
    }

    /// Where the line from the middle of a box leaves its outline.
    private func clip(_ id: String, _ frame: CGRect, toward: CGPoint) -> CGPoint {
        let center = frame.center, dx = toward.x - center.x, dy = toward.y - center.y
        guard dx != 0 || dy != 0 else { return center }
        let shape = spec.position(id).map { spec.nodes[$0].shape }
        let isGroup = spec.groups.contains { $0.id == id }
        let w = frame.width / 2, h = frame.height / 2
        let t: CGFloat = switch isGroup ? nil : shape {
        case .diamond: 1 / (abs(dx) / w + abs(dy) / h)
        case .circle, .doubleCircle, .dot, .ringDot: w / hypot(dx, dy)
        default: min(dx == 0 ? .infinity : w / abs(dx), dy == 0 ? .infinity : h / abs(dy))
        }
        return CGPoint(x: center.x + dx * min(t, 1), y: center.y + dy * min(t, 1))
    }

    private func spoken(_ kind: String) -> String {
        let name = Dictionary(spec.nodes.map { ($0.id, $0.text.replacingOccurrences(of: "\n", with: " ")) } + spec.groups.map { ($0.id, $0.title) }) { a, _ in a }
        let links = spec.edges.prefix(80).filter { !$0.hidden }.map { "\(name[$0.from] ?? $0.from) to \(name[$0.to] ?? $0.to)\($0.label.isEmpty ? "" : ", \($0.label)")" }
        let lone = spec.nodes.filter { node in !spec.edges.contains { $0.from == node.id || $0.to == node.id } }.prefix(60).compactMap { $0.shape == .dot || $0.shape == .ringDot ? nil : name[$0.id] }
        return "\(kind). " + (links + lone).joined(separator: ". ")
    }
}

extension CGRect { var center: CGPoint { CGPoint(x: midX, y: midY) } }
func + (a: CGPoint, b: CGPoint) -> CGPoint { CGPoint(x: a.x + b.x, y: a.y + b.y) }

extension DiagramScene {
    /// Moves everything inside a margin and sets the size from what is drawn.
    func fitted(margin: CGFloat = 12) -> DiagramScene {
        var bounds = CGRect.null
        func add(_ point: CGPoint) { bounds = bounds.union(CGRect(origin: point, size: .zero)) }
        for item in items {
            switch item {
            case .shape(_, let frame, _): bounds = bounds.union(frame)
            case .line(let points, _, _, _, _): points.forEach(add)
            case .words(let text, let at, let size, _, _, let anchor, let mono):
                let area = DiagramText.measure(text, size: size, weight: .semibold, mono: mono)
                bounds = bounds.union(CGRect(x: at.x - area.width * anchor.x, y: at.y - area.height * anchor.y, width: area.width, height: area.height))
            case .wedge(let center, let radius, _, _, _): bounds = bounds.union(CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            }
        }
        guard !bounds.isNull else { return self }
        let by = CGPoint(x: margin - bounds.minX, y: margin - bounds.minY)
        var out = self
        out.size = CGSize(width: bounds.width + margin * 2, height: bounds.height + margin * 2)
        out.items = items.map { item in
            switch item {
            case .shape(let shape, let frame, let style): .shape(shape, frame.offsetBy(dx: by.x, dy: by.y), style)
            case .line(let points, let head, let tail, let style, let smooth): .line(points.map { $0 + by }, head: head, tail: tail, style: style, smooth: smooth)
            case .words(let text, let at, let size, let weight, let paint, let anchor, let mono): .words(text, at + by, size: size, weight: weight, paint: paint, anchor: anchor, mono: mono)
            case .wedge(let center, let radius, let from, let to, let paint): .wedge(center: center + by, radius: radius, from: from, to: to, paint: paint)
            }
        }
        return out
    }
}
