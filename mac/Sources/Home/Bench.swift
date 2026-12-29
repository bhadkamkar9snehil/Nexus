// The bench: this Mac with its agents on the left and the other devices on the right, joined by cables. The screens show the
// recorded calls of the last hour. A file dropped on a device is sent to it.
import SwiftUI

struct Bench: View {
    let name: String, agents: [BenchAgent], nodes: [Node], runs: [Run], now: Milliseconds, trouble: Bool
    @Binding var selected: String
    let width: CGFloat
    @Environment(Router.self) private var router
    @Local private var over = ""
    @Local private var work = DeviceWork()

    static let mat = shade(0x23574E, 0x14302B), wire = shade(0xFFD23F, 0xE6B92E)
    private static func shade(_ light: UInt32, _ dark: UInt32) -> Color {
        func color(_ value: UInt32) -> NSColor { NSColor(srgbRed: Double(value >> 16) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255, alpha: 1) }
        return Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? color(dark) : color(light) })
    }
    private static let height: CGFloat = 440, most = 8

    /// Two columns of four; with few devices one column is enough.
    private func place(_ index: Int, _ count: Int) -> CGPoint {
        let middle = Self.height / 2
        if count <= 4 { return CGPoint(x: width * 0.8, y: middle + (CGFloat(index) - CGFloat(count - 1) / 2) * 104) }
        if index < 4 { return CGPoint(x: width * 0.668, y: 64 + CGFloat(index) * 104) }
        return CGPoint(x: width * 0.888, y: middle + (CGFloat(index - 4) - CGFloat(count - 5) / 2) * 104)
    }
    private func row(_ index: Int, _ count: Int) -> CGPoint { CGPoint(x: width * 0.105, y: Self.height / 2 + (CGFloat(index) - CGFloat(count - 1) / 2) * 80) }
    private var own: CGPoint { CGPoint(x: width * 0.37, y: Self.height / 2) }

    var body: some View {
        let shown = Array(nodes.prefix(nodes.count > Self.most ? Self.most - 1 : Self.most)), count = min(nodes.count, Self.most)
        let mine = shown.map { node in runs.filter { node.is($0.computer) } }
        ZStack {
            Canvas { context, size in
                for x in stride(from: 11.0, to: size.width, by: 22) { for y in stride(from: 11.0, to: size.height, by: 22) {
                    context.fill(Path(ellipseIn: CGRect(x: x - 1.5, y: y - 1.5, width: 3, height: 3)), with: .color(.black.opacity(0.28)))
                } }
                for (index, agent) in agents.enumerated() { draw(&context, [row(index, agents.count), CGPoint(x: width * 0.232, y: 0), own], live: agent.busy, on: true) }
                for (index, node) in shown.enumerated() {
                    let to = place(index, count), bend = CGPoint(x: width * 0.518, y: 0), live = node.online && mine[index].contains { $0.recent(now) }
                    // The far column is reached below the near one.
                    if index >= 4 { draw(&context, [own, bend, CGPoint(x: 0, y: Self.height - 12), CGPoint(x: width * 0.778, y: 0), to], live: live, on: node.online) }
                    else { draw(&context, [own, bend, to], live: live, on: node.online) }
                }
            }.accessibilityHidden(true)
            ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                small(agent.name, "sparkles", lamp: agent.calls > 0 ? .green : nil, ports: [.trailing]) { router.open(.calls, "calls", agent.query) }.help(Words.many(agent.calls, "call")).position(row(index, agents.count))
            }
            if agents.isEmpty { small("Connect an app", "sparkles", lamp: nil, ports: [.trailing]) { router.open(.settings, "apps") }.position(row(0, 1)) }
            this.position(own)
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, node in device(node, mine[index]).position(place(index, count)) }
            if nodes.count > Self.most { small("\(nodes.count - shown.count) more", "desktopcomputer", lamp: nil, ports: []) { router.open(.devices) }.position(place(Self.most - 1, Self.most)) }
            if nodes.isEmpty { small("Pair a computer", "desktopcomputer", lamp: nil, ports: [.leading]) { router.open(.devices) }.position(place(0, 1)) }
        }
        .frame(width: width, height: Self.height).background(Self.mat)
        .overlay(alignment: .bottomLeading) {
            if !work.note.isEmpty { Text(work.note).font(.callout).foregroundStyle(.white).padding(.horizontal, 10).padding(.vertical, 5).background(Color(hex: "#0a1210") ?? .black, in: .rect(cornerRadius: 6)).padding(12).accessibilityAddTraits(.updatesFrequently) }
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Agents and computers")
    }

    /// A cable with square, rounded bends. Between the first and the last point every other one gives only the next x or y.
    private func draw(_ context: inout GraphicsContext, _ points: [CGPoint], live: Bool, on: Bool) {
        guard let first = points.first, let last = points.last else { return }
        var corners = [first]
        var at = first
        for (index, point) in points.dropFirst().dropLast().enumerated() { at = index % 2 == 0 ? CGPoint(x: point.x, y: at.y) : CGPoint(x: at.x, y: point.y); corners.append(at) }
        corners += [CGPoint(x: at.x, y: last.y), last]
        let path = Path { path in
            path.move(to: first)
            for index in 1..<(corners.count - 1) {
                let bend = corners[index], next = corners[index + 1], before = corners[index - 1]
                let radius = min(12, hypot(next.x - bend.x, next.y - bend.y) / 2, hypot(before.x - bend.x, before.y - bend.y) / 2)
                if radius > 0.5 { path.addArc(tangent1End: bend, tangent2End: next, radius: radius) } else { path.addLine(to: bend) }
            }
            path.addLine(to: last)
        }
        if on { context.stroke(path, with: .color(Self.wire), style: StrokeStyle(lineWidth: 3, lineJoin: .round)) }
        else { context.stroke(path, with: .color(.white.opacity(0.4)), style: StrokeStyle(lineWidth: 2, dash: [3, 6])) }
        if live { context.stroke(path, with: .color(.white), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [2, 14])) }
    }

    private var this: some View {
        let trace = CallTrace60(runs.filter { $0.source != "peer" }, now: now)
        return Button { router.open(.settings, "health") } label: {
            VStack(spacing: 6) {
                head(name, "laptopcomputer", lamp: trouble ? .orange : .green)
                VStack(alignment: .leading, spacing: 4) {
                    Text(trace.count > 0 ? Words.many(trace.count, "call") : "Quiet").font(.callout.monospaced())
                    TraceBars(trace: trace, color: Self.glow, wrong: .orange)
                }.padding(8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).background(Self.screen, in: .rect(cornerRadius: 4))
            }.padding(10).modifier(Unit(width: 188, height: 150, ports: [.leading, .trailing]))
        }.buttonStyle(.plain).accessibilityLabel("\(name), \(Words.many(trace.count, "call")) in the last hour" + (trouble ? ", needs attention" : ""))
    }
    private func device(_ node: Node, _ mine: [Run]) -> some View {
        let trace = CallTrace60(mine, now: now), words = !node.online ? node.state : trace.count > 0 ? Words.many(trace.count, "call") : "Quiet"
        let warned = trace.failed > 0 || (node.device?.daysLeft ?? 99) < 14, takes = node.device?.takesFiles == true, chosen = selected == node.id
        return Button { selected = chosen ? "" : node.id } label: {
            VStack(spacing: 6) {
                head(node.id, node.symbol, lamp: !node.online ? nil : warned ? .orange : .green)
                HStack(spacing: 6) {
                    Text(words).font(.caption.monospaced()).lineLimit(1).fixedSize()
                    if node.online { TraceBars(trace: trace, color: Self.glow, wrong: .orange).frame(maxHeight: 22) } else { Spacer(minLength: 0) }
                }.padding(.horizontal, 8).frame(maxWidth: .infinity, minHeight: 34, maxHeight: 34, alignment: .leading).background(Self.screen, in: .rect(cornerRadius: 4))
            }.padding(10).opacity(node.online ? 1 : 0.75)
                .modifier(Unit(width: 180, height: 80, ports: [.leading], outline: over == node.id ? .white : chosen ? Self.wire : nil))
        }
        .buttonStyle(.plain).help(node.id).accessibilityLabel("\(node.id), \(node.online ? node.pathName : node.state), \(words)").accessibilityAddTraits(chosen ? .isSelected : [])
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            guard takes, !files.isEmpty else { return false }
            work.send(files, to: node.id)
            return true
        } isTargeted: { over = $0 && takes ? node.id : over == node.id ? "" : over }
    }
    private func small(_ title: String, _ symbol: String, lamp: Color?, ports: [HorizontalEdge], _ open: @escaping () -> Void) -> some View {
        Button(action: open) { head(title, symbol, lamp: lamp).padding(.horizontal, 12).modifier(Unit(width: 172, height: 44, ports: ports)) }.buttonStyle(.plain)
    }
    private func head(_ title: String, _ symbol: String, lamp: Color?) -> some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).foregroundStyle(.white.opacity(0.65)).frame(width: 16)
            Text(title).fontWeight(.semibold).lineLimit(1)
            Spacer(minLength: 4)
            Circle().fill(lamp ?? Color.black.opacity(0.6)).frame(width: 7, height: 7)
        }
    }
    private static let screen = Color(hex: "#0a1210") ?? .black, glow = Color(hex: "#6fd8b4") ?? .mint
}

/// The case of an instrument, with a socket where a cable ends.
private struct Unit: ViewModifier {
    let width: CGFloat, height: CGFloat, ports: [HorizontalEdge]
    var outline: Color?
    func body(content: Content) -> some View {
        content.foregroundStyle(.white).frame(width: width, height: height)
            .background(LinearGradient(colors: [Color(hex: "#343c3a") ?? .gray, Color(hex: "#272e2c") ?? .black], startPoint: .top, endPoint: .bottom), in: .rect(cornerRadius: 7))
            .overlay { RoundedRectangle(cornerRadius: 7).stroke(outline ?? .white.opacity(0.14), lineWidth: outline == nil ? 1 : 2) }
            .overlay(alignment: .leading) { if ports.contains(.leading) { socket.offset(x: -8) } }
            .overlay(alignment: .trailing) { if ports.contains(.trailing) { socket.offset(x: 8) } }
            .contentShape(.rect)
    }
    private var socket: some View {
        ZStack { Circle().fill(Color(hex: "#aeb9b5") ?? .gray); Circle().fill(.black).padding(1.5); Circle().fill(Bench.wire).padding(4.5) }.frame(width: 16, height: 16).accessibilityHidden(true)
    }
}
