import SwiftUI

/// One computer on the map: this one in the middle, or one paired with it.
struct MapNode: Identifiable {
    var id: String, name: String, symbol: String, state: String?, label: String?, facts: String
    var link = Link.none
    enum Link { case live, quiet, down, none }
}
/// The paired computers in the order every page shows them: own first, then those online.
func mapOrder(_ peers: [Peer]) -> [Peer] {
    peers.sorted { ($1.own == true ? 1 : 0, $1.online == true ? 1 : 0, $0.name) < ($0.own == true ? 1 : 0, $0.online == true ? 1 : 0, $1.name) }
}
extension Peer {
    var mapLink: MapNode.Link { !enabled || !paired || online == false ? .down : online == true ? .live : .quiet }
}

/// This Mac in the middle with a line to each other computer. A solid strong line is a live connection, a dashed one is not.
struct ComputerMap: View {
    let center: MapNode, others: [MapNode]
    var selected: String?
    let open: (MapNode) -> Void
    /// With more than six, a computer shows its name and state; the rest is in the tooltip.
    private var roomy: Bool { others.count <= 6 }
    private var row: CGFloat { roomy ? 70 : 58 }

    var body: some View {
        // Right side first, then left, so that one computer makes one straight line.
        let right = others.indices.filter { $0 % 2 == 0 }.map { others[$0] }
        let left = others.indices.filter { $0 % 2 == 1 }.map { others[$0] }
        let height = max(CGFloat(max(right.count, left.count)) * row, 76)
        GeometryReader { room in
            let width = min(room.size.width, 860), start = (room.size.width - width) / 2
            let middle = min(230, width * 0.34), side = max(120, min(270, (width - middle) / 2 - 28))
            let hub = CGPoint(x: room.size.width / 2, y: height / 2)
            let placed = place(right, x: start + width - side / 2, height: height) + place(left, x: start + side / 2, height: height)
            ZStack {
                Canvas { context, _ in
                    for (node, at) in placed {
                        let way: CGFloat = at.x > hub.x ? 1 : -1
                        let from = CGPoint(x: hub.x + way * middle / 2, y: hub.y), to = CGPoint(x: at.x - way * side / 2, y: at.y), bend = (from.x + to.x) / 2
                        let line = Path { $0.move(to: from); $0.addCurve(to: to, control1: .init(x: bend, y: from.y), control2: .init(x: bend, y: to.y)) }
                        switch node.link {
                        case .live: context.stroke(line, with: .color(.markActive), lineWidth: 2)
                        case .quiet: context.stroke(line, with: .color(.markQuiet), lineWidth: 2)
                        case .down: context.stroke(line, with: .color(.markQuiet), style: StrokeStyle(lineWidth: 1.5, dash: [4, 4]))
                        case .none: context.stroke(line, with: .color(.markQuiet), style: StrokeStyle(lineWidth: 1, dash: [1, 5]))
                        }
                    }
                }.accessibilityHidden(true)
                box(center, width: middle, height: 68).position(hub)
                ForEach(placed, id: \.0.id) { node, at in box(node, width: side, height: roomy ? 62 : 50).position(at) }
            }
        }
        .frame(height: height)
        .accessibilityElement(children: .contain).accessibilityLabel("Computers")
    }
    private func place(_ nodes: [MapNode], x: CGFloat, height: CGFloat) -> [(MapNode, CGPoint)] {
        nodes.enumerated().map { ($0.element, CGPoint(x: x, y: height / 2 + (CGFloat($0.offset) - CGFloat(nodes.count - 1) / 2) * row)) }
    }
    private func box(_ node: MapNode, width: CGFloat, height: CGFloat) -> some View {
        let text = [node.name, node.label ?? node.state.map(Words.plain), node.facts.isEmpty ? nil : node.facts].compactMap { $0 }.joined(separator: "\n")
        return Button { open(node) } label: {
            HStack(spacing: 8) {
                Image(systemName: node.symbol).foregroundStyle(.secondary).frame(width: 18).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(node.name).fontWeight(.medium).lineLimit(1)
                    if let state = node.state { StateLabel(state, label: node.label).controlSize(.small) }
                    if !node.facts.isEmpty && (node.state == nil || height > 56) { Text(node.facts).font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(1) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 10).frame(width: width, height: height).clipped()
            .background(Color.group, in: .rect(cornerRadius: 10))
            .overlay { if node.id == selected { RoundedRectangle(cornerRadius: 10).stroke(Color.accentColor, lineWidth: 2) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).help(text).accessibilityElement(children: .ignore).accessibilityLabel(text.replacingOccurrences(of: "\n", with: ", "))
        .accessibilityAddTraits(node.id == selected ? [.isButton, .isSelected] : .isButton)
    }
}
