// Puts boxes in layers so that arrows mostly point one way. Used by Mermaid graphs and by the graph of recorded work.
import Foundation

enum LayerDirection: Sendable { case down, up, right, left
    var sideways: Bool { self == .right || self == .left }
}
struct LayeredEdge: Sendable { var from: Int, to: Int, label: CGSize? = nil }
struct LayeredResult: Sendable {
    var centers: [CGPoint]
    /// For each edge the points it passes, from its start to its end. Empty for an edge of a box to itself.
    var routes: [[CGPoint]]
    var labels: [CGPoint?]
    var size: CGSize
    /// Some arrows had to point backwards, because the links go in a circle.
    var circular: Bool
}

enum Layered {
    /// `sizes` are the boxes; edges name them by position. Every loop below is bounded, so any graph ends, circles included.
    static func layout(sizes: [CGSize], edges: [LayeredEdge], direction: LayerDirection, gap: CGFloat = 28, layerGap: CGFloat = 52) -> LayeredResult {
        let count = sizes.count
        guard count > 0 else { return LayeredResult(centers: [], routes: edges.map { _ in [] }, labels: edges.map { _ in nil }, size: .zero, circular: false) }
        let (reversed, order) = acyclic(count, edges)
        // With words on arrows every step has a row of its own for them, so words never lie on a box.
        let step = edges.contains { $0.label != nil } ? 2 : 1
        var layer = layers(count, edges, reversed, order, step)

        var breadth = sizes.map { direction.sideways ? $0.height : $0.width }
        var depth = sizes.map { direction.sideways ? $0.width : $0.height }
        var chains: [[Int]] = []
        var up = [[Int]](repeating: [], count: count), down = [[Int]](repeating: [], count: count)
        var labelAt = [Int?](repeating: nil, count: edges.count)
        for (index, edge) in edges.enumerated() {
            guard edge.from != edge.to else { chains.append([]); continue }
            let (a, b) = reversed.contains(index) ? (edge.to, edge.from) : (edge.from, edge.to)
            var chain = [a]
            var row = layer[a] + 1
            while row < layer[b], breadth.count < 6000 {
                let middle = row == (layer[a] + layer[b]) / 2 && edge.label != nil
                let size = middle ? edge.label! : .zero
                if middle { labelAt[index] = breadth.count }
                layer.append(row); breadth.append(direction.sideways ? size.height : size.width); depth.append(direction.sideways ? size.width : size.height)
                up.append([]); down.append([])
                chain.append(breadth.count - 1)
                row += 1
            }
            chain.append(b)
            for (top, bottom) in zip(chain, chain.dropFirst()) { down[top].append(bottom); up[bottom].append(top) }
            chains.append(chain)
        }

        let total = breadth.count
        var rows = [[Int]](repeating: [], count: (layer.max() ?? 0) + 1)
        for node in order { rows[layer[node]].append(node) }
        for node in count..<total { rows[layer[node]].append(node) }
        sort(&rows, up: up, down: down, total: total)

        var x = [CGFloat](repeating: 0, count: total)
        func separation(_ a: Int, _ b: Int) -> CGFloat { (breadth[a] + breadth[b]) / 2 + (a >= count && b >= count ? gap / 2 : gap) }
        for row in rows { for (previous, node) in zip(row, row.dropFirst()) { x[node] = x[previous] + separation(previous, node) } }
        for pass in 0..<10 {
            let downward = pass % 2 == 0
            for row in downward ? rows : rows.reversed() {
                let wanted = row.map { node -> CGFloat in
                    let near = pass >= 8 ? up[node] + down[node] : downward ? up[node] : down[node]
                    return near.isEmpty ? x[node] : near.reduce(0) { $0 + x[$1] } / CGFloat(near.count)
                }
                for (node, value) in zip(row, place(wanted, row.indices.dropFirst().map { separation(row[$0 - 1], row[$0]) })) { x[node] = value }
            }
        }
        var y = [CGFloat](repeating: 0, count: total)
        var top: CGFloat = 0
        for row in rows {
            let height = row.map { depth[$0] }.max() ?? 0
            for node in row { y[node] = top + height / 2 }
            top += height + layerGap / CGFloat(step)
        }
        let bottom = max(0, top - layerGap / CGFloat(step))
        let left = (0..<total).map { x[$0] - breadth[$0] / 2 }.min() ?? 0
        let right = (0..<total).map { x[$0] + breadth[$0] / 2 }.max() ?? 0
        let width = right - left

        func point(_ node: Int) -> CGPoint {
            let across = x[node] - left, along = y[node]
            switch direction {
            case .down: return CGPoint(x: across, y: along)
            case .up: return CGPoint(x: across, y: bottom - along)
            case .right: return CGPoint(x: along, y: across)
            case .left: return CGPoint(x: bottom - along, y: across)
            }
        }
        return LayeredResult(
            centers: (0..<count).map(point),
            routes: chains.enumerated().map { index, chain in (reversed.contains(index) ? chain.reversed() : chain).map(point) },
            labels: labelAt.map { $0.map(point) },
            size: direction.sideways ? CGSize(width: bottom, height: width) : CGSize(width: width, height: bottom),
            circular: !reversed.isEmpty)
    }

    /// Depth first, without recursion: an arrow back to a box on the way there closes a circle and is turned around.
    private static func acyclic(_ count: Int, _ edges: [LayeredEdge]) -> (Set<Int>, [Int]) {
        var out = [[Int]](repeating: [], count: count), incoming = [Int](repeating: 0, count: count)
        for (index, edge) in edges.enumerated() where edge.from != edge.to { out[edge.from].append(index); incoming[edge.to] += 1 }
        var state = [UInt8](repeating: 0, count: count), reversed = Set<Int>(), order: [Int] = []
        for root in (0..<count).filter({ incoming[$0] == 0 }) + Array(0..<count) where state[root] == 0 {
            var stack = [(root, 0)]
            state[root] = 1; order.append(root)
            while let (node, next) = stack.last {
                guard next < out[node].count else { state[node] = 2; stack.removeLast(); continue }
                stack[stack.count - 1].1 += 1
                let index = out[node][next], to = edges[index].to
                if state[to] == 1 { reversed.insert(index) }
                else if state[to] == 0 { state[to] = 1; order.append(to); stack.append((to, 0)) }
            }
        }
        return (reversed, order)
    }
    private static func layers(_ count: Int, _ edges: [LayeredEdge], _ reversed: Set<Int>, _ order: [Int], _ step: Int) -> [Int] {
        var out = [[Int]](repeating: [], count: count), waiting = [Int](repeating: 0, count: count)
        for (index, edge) in edges.enumerated() where edge.from != edge.to {
            let (a, b) = reversed.contains(index) ? (edge.to, edge.from) : (edge.from, edge.to)
            out[a].append(b); waiting[b] += 1
        }
        var layer = [Int](repeating: 0, count: count)
        var ready = order.filter { waiting[$0] == 0 }, next = 0
        while next < ready.count {
            let node = ready[next]; next += 1
            for to in out[node] {
                layer[to] = max(layer[to], layer[node] + step)
                waiting[to] -= 1
                if waiting[to] == 0 { ready.append(to) }
            }
        }
        // A start that only feeds a late box sits just before it, not at the very top.
        let fed = Set(out.flatMap { $0 })
        for node in 0..<count where !fed.contains(node) && !out[node].isEmpty { layer[node] = max(0, out[node].map { layer[$0] - step }.min() ?? 0) }
        return layer
    }
    /// Orders each row by the average position of its neighbours, to cross fewer arrows.
    private static func sort(_ rows: inout [[Int]], up: [[Int]], down: [[Int]], total: Int) {
        var position = [CGFloat](repeating: 0, count: total)
        for row in rows { for (index, node) in row.enumerated() { position[node] = CGFloat(index) } }
        for pass in 0..<6 {
            let downward = pass % 2 == 0, near = downward ? up : down
            for row in downward ? Array(rows.indices) : rows.indices.reversed() {
                let keys = rows[row].map { node in (node, near[node].isEmpty ? position[node] : near[node].reduce(0) { $0 + position[$1] } / CGFloat(near[node].count)) }
                rows[row] = keys.enumerated().sorted { ($0.element.1, $0.offset) < ($1.element.1, $1.offset) }.map(\.element.0)
                for (index, node) in rows[row].enumerated() { position[node] = CGFloat(index) }
            }
        }
    }
    /// The positions closest to the wanted ones that keep the order and the distances.
    private static func place(_ wanted: [CGFloat], _ distances: [CGFloat]) -> [CGFloat] {
        var offsets: [CGFloat] = [0]
        for distance in distances { offsets.append(offsets.last! + distance) }
        var blocks: [(sum: CGFloat, count: Int)] = []
        for (value, offset) in zip(wanted, offsets) {
            var block = (sum: value - offset, count: 1)
            while let last = blocks.last, last.sum / CGFloat(last.count) >= block.sum / CGFloat(block.count) {
                block = (block.sum + last.sum, block.count + last.count)
                blocks.removeLast()
            }
            blocks.append(block)
        }
        var out: [CGFloat] = []
        for block in blocks { for _ in 0..<block.count { out.append(block.sum / CGFloat(block.count) + offsets[out.count]) } }
        return out
    }
}
