// A diagram as plain shapes, lines and words. Every kind of diagram ends here, so one view draws, zooms, speaks and saves them all.
import SwiftUI

enum DiagramShape: Sendable, Equatable {
    case rect, round, stadium, subroutine, cylinder, circle, doubleCircle, diamond, hexagon, flag, parallelogram, parallelogramBack, trapezoid, trapezoidBack
    case note, dot, ringDot, bar, actor, cloud, bang, plain
}
enum DiagramHead: Sendable, Equatable { case none, arrow, open, cross, circle, triangle, diamond, hollowDiamond, one, zeroOrOne, oneOrMore, zeroOrMore }
/// What a colour is for. The view picks the real colour, so light and dark both work.
enum DiagramPaint: Sendable, Equatable {
    case none, node, group, note, text, faint, line, accent, paper
    case series(Int)
    case hex(UInt32)
}
struct DiagramStyle: Sendable, Equatable {
    var fill: DiagramPaint = .node, stroke: DiagramPaint = .line, ink: DiagramPaint = .text
    var dashed = false, width: CGFloat = 1.2
}
enum DiagramItem: Sendable {
    case shape(DiagramShape, CGRect, DiagramStyle)
    /// A line through these points; `smooth` rounds its corners.
    case line([CGPoint], head: DiagramHead, tail: DiagramHead, style: DiagramStyle, smooth: Bool)
    /// Words centred on a point, or starting or ending there.
    case words(String, CGPoint, size: CGFloat, weight: Font.Weight, paint: DiagramPaint, anchor: UnitPoint, mono: Bool)
    case wedge(center: CGPoint, radius: CGFloat, from: Double, to: Double, paint: DiagramPaint)
}
struct DiagramScene: Sendable {
    var size = CGSize(width: 1, height: 1)
    var items: [DiagramItem] = []
    /// What VoiceOver reads instead of the picture.
    var spoken = ""

    mutating func text(_ text: String, _ at: CGPoint, size: CGFloat = 12, weight: Font.Weight = .regular, paint: DiagramPaint = .text, anchor: UnitPoint = .center, mono: Bool = false) {
        items.append(.words(text, at, size: size, weight: weight, paint: paint, anchor: anchor, mono: mono))
    }
    mutating func box(_ shape: DiagramShape, _ frame: CGRect, _ style: DiagramStyle = DiagramStyle()) { items.append(.shape(shape, frame, style)) }
    mutating func line(_ points: [CGPoint], head: DiagramHead = .none, tail: DiagramHead = .none, style: DiagramStyle = DiagramStyle(fill: .none), smooth: Bool = false) {
        items.append(.line(points, head: head, tail: tail, style: style, smooth: smooth))
    }
}

/// How large words will be, known before anything is on screen.
enum DiagramText {
    static func lineHeight(_ size: CGFloat) -> CGFloat { (size * 1.3).rounded(.up) }
    static func measure(_ text: String, size: CGFloat = 12, weight: NSFont.Weight = .regular, mono: Bool = false) -> CGSize {
        let font = mono ? NSFont.monospacedSystemFont(ofSize: size, weight: weight) : NSFont.systemFont(ofSize: size, weight: weight)
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        let width = lines.map { (String($0) as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
        return CGSize(width: ceil(width), height: CGFloat(max(lines.count, 1)) * lineHeight(size))
    }
    /// Breaks long words onto several lines at spaces, and very long ones anywhere.
    static func wrap(_ text: String, width: Int = 32) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            var out: [String] = [], current = ""
            for word in line.split(separator: " ") {
                var word = String(word)
                while word.count > width {
                    if !current.isEmpty { out.append(current); current = "" }
                    out.append(String(word.prefix(width))); word = String(word.dropFirst(width))
                }
                if current.isEmpty { current = word } else if current.count + 1 + word.count <= width { current += " " + word } else { out.append(current); current = word }
            }
            if !current.isEmpty { out.append(current) }
            return out.prefix(12).joined(separator: "\n")
        }.joined(separator: "\n")
    }
}

/// Why a diagram is not drawn. The page then shows its source and this sentence.
struct DiagramProblem: Error { let sentence: String
    init(_ sentence: String) { self.sentence = sentence }
    static func line(_ text: some StringProtocol) -> DiagramProblem {
        DiagramProblem("This Mermaid diagram could not be rendered: the line “\(text.trimmingCharacters(in: .whitespaces).prefix(80))” is not understood.")
    }
    static let tooLarge = DiagramProblem("This Mermaid diagram could not be rendered: it is too large to draw here.")
}
