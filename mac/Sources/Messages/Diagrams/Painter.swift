// The shapes and arrow heads of a scene, drawn with SwiftUI.
import SwiftUI

enum DiagramPainter {
    private static let series: [Color] = [.blue, .orange, .green, .purple, .red, .teal, .pink, .indigo, .brown, .mint]

    static func color(_ paint: DiagramPaint) -> Color {
        switch paint {
        case .none: .clear
        case .node: Color(nsColor: .controlBackgroundColor)
        case .group: Color.primary.opacity(0.045)
        case .note: Color.yellow.opacity(0.18)
        case .text: .primary
        case .faint: .secondary
        case .line: Color.primary.opacity(0.45)
        case .accent: .accentColor
        case .paper: Color(nsColor: .textBackgroundColor)
        case .series(let index): series[abs(index) % series.count]
        case .hex(let value): Color(.sRGB, red: Double(value >> 16 & 255) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
        }
    }

    static func draw(_ item: DiagramItem, in context: inout GraphicsContext) {
        switch item {
        case .shape(let shape, let frame, let style): draw(shape, frame, style, &context)
        case .line(let points, let head, let tail, let style, let smooth): draw(points, head, tail, style, smooth, &context)
        case .words(let text, let at, let size, let weight, let paint, let anchor, let mono): draw(text, at, size, weight, paint, anchor, mono, &context)
        case .wedge(let center, let radius, let from, let to, let paint):
            var path = Path()
            path.move(to: center)
            path.addArc(center: center, radius: radius, startAngle: .degrees(from), endAngle: .degrees(to), clockwise: false)
            path.closeSubpath()
            context.fill(path, with: .color(color(paint)))
            context.stroke(path, with: .color(color(.paper)), lineWidth: 1.5)
        }
    }

    private static func draw(_ text: String, _ at: CGPoint, _ size: CGFloat, _ weight: Font.Weight, _ paint: DiagramPaint, _ anchor: UnitPoint, _ mono: Bool, _ context: inout GraphicsContext) {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false), height = DiagramText.lineHeight(size)
        let top = at.y - height * CGFloat(lines.count) * anchor.y
        for (index, line) in lines.enumerated() {
            let words = Text(verbatim: String(line)).font(.system(size: size, weight: weight, design: mono ? .monospaced : .default)).foregroundStyle(color(paint))
            context.draw(words, at: CGPoint(x: at.x, y: top + height * (CGFloat(index) + 0.5)), anchor: UnitPoint(x: anchor.x, y: 0.5))
        }
    }

    static func outline(_ shape: DiagramShape, _ r: CGRect) -> Path {
        let slant = min(r.height / 2, 16)
        func polygon(_ points: [(CGFloat, CGFloat)]) -> Path {
            var path = Path(); path.addLines(points.map { CGPoint(x: $0.0, y: $0.1) }); path.closeSubpath(); return path
        }
        switch shape {
        case .rect, .subroutine: return Path(roundedRect: r, cornerRadius: 3)
        case .round: return Path(roundedRect: r, cornerRadius: 9)
        case .stadium: return Path(roundedRect: r, cornerRadius: r.height / 2)
        case .circle, .doubleCircle, .dot, .ringDot: return Path(ellipseIn: r)
        case .diamond: return polygon([(r.midX, r.minY), (r.maxX, r.midY), (r.midX, r.maxY), (r.minX, r.midY)])
        case .hexagon: return polygon([(r.minX + slant, r.minY), (r.maxX - slant, r.minY), (r.maxX, r.midY), (r.maxX - slant, r.maxY), (r.minX + slant, r.maxY), (r.minX, r.midY)])
        case .flag: return polygon([(r.minX, r.minY), (r.maxX, r.minY), (r.maxX, r.maxY), (r.minX, r.maxY), (r.minX + slant, r.midY)])
        case .parallelogram: return polygon([(r.minX + slant, r.minY), (r.maxX, r.minY), (r.maxX - slant, r.maxY), (r.minX, r.maxY)])
        case .parallelogramBack: return polygon([(r.minX, r.minY), (r.maxX - slant, r.minY), (r.maxX, r.maxY), (r.minX + slant, r.maxY)])
        case .trapezoid: return polygon([(r.minX + slant, r.minY), (r.maxX - slant, r.minY), (r.maxX, r.maxY), (r.minX, r.maxY)])
        case .trapezoidBack: return polygon([(r.minX, r.minY), (r.maxX, r.minY), (r.maxX - slant, r.maxY), (r.minX + slant, r.maxY)])
        case .note: return polygon([(r.minX, r.minY), (r.maxX - 10, r.minY), (r.maxX, r.minY + 10), (r.maxX, r.maxY), (r.minX, r.maxY)])
        case .bar: return Path(roundedRect: r, cornerRadius: 2)
        case .cylinder:
            let cap: CGFloat = 7
            var path = Path()
            path.move(to: CGPoint(x: r.minX, y: r.minY + cap))
            path.addQuadCurve(to: CGPoint(x: r.maxX, y: r.minY + cap), control: CGPoint(x: r.midX, y: r.minY - cap))
            path.addLine(to: CGPoint(x: r.maxX, y: r.maxY - cap))
            path.addQuadCurve(to: CGPoint(x: r.minX, y: r.maxY - cap), control: CGPoint(x: r.midX, y: r.maxY + cap))
            path.closeSubpath()
            return path
        case .cloud, .bang:
            var path = Path()
            let count = shape == .bang ? 14 : 10
            func edge(_ step: Int, _ grow: CGFloat) -> CGPoint {
                let angle = Double(step) / Double(count) * 2 * .pi
                return CGPoint(x: r.midX + cos(angle) * (r.width / 2 - 6) * grow, y: r.midY + sin(angle) * (r.height / 2 - 4) * grow)
            }
            path.move(to: edge(0, 1))
            for step in 0..<count {
                let mid = CGPoint(x: (edge(step, 1).x + edge(step + 1, 1).x) / 2, y: (edge(step, 1).y + edge(step + 1, 1).y) / 2)
                let out: CGFloat = shape == .bang ? 0.45 : 0.3
                path.addQuadCurve(to: edge(step + 1, 1), control: CGPoint(x: mid.x + (mid.x - r.midX) * out, y: mid.y + (mid.y - r.midY) * out))
            }
            return path
        case .actor, .plain: return Path()
        }
    }

    private static func draw(_ shape: DiagramShape, _ r: CGRect, _ style: DiagramStyle, _ context: inout GraphicsContext) {
        let stroke = StrokeStyle(lineWidth: style.width, dash: style.dashed ? [5, 4] : [])
        if shape == .actor {
            var path = Path()
            path.addEllipse(in: CGRect(x: r.midX - 6, y: r.minY, width: 12, height: 12))
            path.move(to: CGPoint(x: r.midX, y: r.minY + 12)); path.addLine(to: CGPoint(x: r.midX, y: r.minY + 26))
            path.move(to: CGPoint(x: r.midX - 11, y: r.minY + 17)); path.addLine(to: CGPoint(x: r.midX + 11, y: r.minY + 17))
            path.move(to: CGPoint(x: r.midX - 9, y: r.minY + 36)); path.addLine(to: CGPoint(x: r.midX, y: r.minY + 26)); path.addLine(to: CGPoint(x: r.midX + 9, y: r.minY + 36))
            context.stroke(path, with: .color(color(style.stroke)), style: stroke)
            return
        }
        if shape == .plain { return }
        let path = outline(shape, r)
        if shape == .dot || shape == .bar { context.fill(path, with: .color(color(.text))); return }
        // A note is tinted paper: lines behind it must not show through.
        if style.fill == .note { context.fill(path, with: .color(color(.paper))) }
        if style.fill != .none { context.fill(path, with: .color(color(style.fill))) }
        context.stroke(path, with: .color(color(style.stroke)), style: stroke)
        var extra = Path()
        switch shape {
        case .subroutine:
            for x in [r.minX + 7, r.maxX - 7] { extra.move(to: CGPoint(x: x, y: r.minY)); extra.addLine(to: CGPoint(x: x, y: r.maxY)) }
        case .doubleCircle: extra.addEllipse(in: r.insetBy(dx: 4, dy: 4))
        case .cylinder:
            extra.move(to: CGPoint(x: r.minX, y: r.minY + 7)); extra.addQuadCurve(to: CGPoint(x: r.maxX, y: r.minY + 7), control: CGPoint(x: r.midX, y: r.minY + 21))
        case .note: extra.move(to: CGPoint(x: r.maxX - 10, y: r.minY)); extra.addLine(to: CGPoint(x: r.maxX - 10, y: r.minY + 10)); extra.addLine(to: CGPoint(x: r.maxX, y: r.minY + 10))
        case .ringDot: context.fill(Path(ellipseIn: r.insetBy(dx: 4, dy: 4)), with: .color(color(.text)))
        default: return
        }
        context.stroke(extra, with: .color(color(style.stroke)), style: stroke)
    }

    private static func draw(_ points: [CGPoint], _ head: DiagramHead, _ tail: DiagramHead, _ style: DiagramStyle, _ smooth: Bool, _ context: inout GraphicsContext) {
        guard points.count > 1 else { return }
        var path = Path()
        path.move(to: points[0])
        if smooth && points.count > 2 {
            for index in 1..<points.count - 1 {
                let mid = CGPoint(x: (points[index].x + points[index + 1].x) / 2, y: (points[index].y + points[index + 1].y) / 2)
                if index == points.count - 2 { path.addQuadCurve(to: points[index + 1], control: points[index]) }
                else { path.addQuadCurve(to: mid, control: points[index]) }
            }
        } else {
            for point in points.dropFirst() { path.addLine(to: point) }
        }
        context.stroke(path, with: .color(color(style.stroke)), style: StrokeStyle(lineWidth: style.width, lineCap: .round, lineJoin: .round, dash: style.dashed ? [5, 4] : []))
        mark(head, at: points[points.count - 1], from: points[points.count - 2], style, &context)
        mark(tail, at: points[0], from: points[1], style, &context)
    }

    /// An arrow head or a crow's foot at the end of a line that comes from `from`.
    private static func mark(_ head: DiagramHead, at tip: CGPoint, from: CGPoint, _ style: DiagramStyle, _ context: inout GraphicsContext) {
        guard head != .none else { return }
        let length = max(hypot(tip.x - from.x, tip.y - from.y), 0.001)
        let dx = (tip.x - from.x) / length, dy = (tip.y - from.y) / length
        /// `back` along the line from the tip, `side` across it.
        func point(_ back: CGFloat, _ side: CGFloat) -> CGPoint { CGPoint(x: tip.x - dx * back - dy * side, y: tip.y - dy * back + dx * side) }
        var path = Path()
        var fill: DiagramPaint?
        func ring(_ back: CGFloat) { let c = point(back, 0); let circle = Path(ellipseIn: CGRect(x: c.x - 4, y: c.y - 4, width: 8, height: 8)); context.fill(circle, with: .color(color(.paper))); context.stroke(circle, with: .color(color(style.stroke)), lineWidth: style.width) }
        func tick(_ back: CGFloat) { path.move(to: point(back, 6)); path.addLine(to: point(back, -6)) }
        func foot() { for side in [CGFloat(-7), 0, 7] { path.move(to: point(10, 0)); path.addLine(to: point(0, side)) } }
        switch head {
        case .none: return
        case .arrow: path.addLines([point(0, 0), point(9, 4.5), point(9, -4.5)]); path.closeSubpath(); fill = style.stroke
        case .open: path.move(to: point(9, 5)); path.addLine(to: point(0, 0)); path.addLine(to: point(9, -5))
        case .cross: path.move(to: point(10, 5)); path.addLine(to: point(2, -5)); path.move(to: point(10, -5)); path.addLine(to: point(2, 5))
        case .circle: ring(4); return
        case .triangle: path.addLines([point(0, 0), point(12, 7), point(12, -7)]); path.closeSubpath(); fill = .paper
        case .diamond, .hollowDiamond: path.addLines([point(0, 0), point(8, 5), point(16, 0), point(8, -5)]); path.closeSubpath(); fill = head == .diamond ? style.stroke : .paper
        case .one: tick(6); tick(11)
        case .zeroOrOne: tick(6); ring(13)
        case .oneOrMore: foot(); tick(13)
        case .zeroOrMore: foot(); ring(15)
        }
        if let fill { context.fill(path, with: .color(color(fill))) }
        context.stroke(path, with: .color(color(style.stroke)), style: StrokeStyle(lineWidth: style.width, lineJoin: .round))
    }
}
