// Reads Mermaid text. It is strict on purpose: a line it does not understand stops the drawing, so no picture is ever wrong.
import SwiftUI

struct MermaidSource {
    /// The first line that says which kind of diagram this is.
    var head: String
    /// Every other line, comments removed. Indentation is kept: mind maps are read by it.
    var lines: [String]
    var title: String?

    /// Lines without their indentation and without empty ones.
    var statements: [String] { lines.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }

    init(_ text: String) {
        var rows = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        while rows.first?.trimmingCharacters(in: .whitespaces).isEmpty == true { rows.removeFirst() }
        if rows.first?.trimmingCharacters(in: .whitespaces) == "---", let end = rows.dropFirst().firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == "---" }) {
            title = rows[1..<end].first { $0.hasPrefix("title:") }.map { MermaidSource.unquote(String($0.dropFirst(6))) }
            rows.removeSubrange(0...end)
        }
        var out: [String] = [], setting = false
        for row in rows {
            let trimmed = row.trimmingCharacters(in: .whitespaces)
            if setting { setting = !trimmed.hasSuffix("}%%"); continue }
            if trimmed.hasPrefix("%%{") { setting = !trimmed.hasSuffix("}%%"); continue }
            if trimmed.hasPrefix("%%") || (out.isEmpty && trimmed.isEmpty) { continue }
            out.append(row)
        }
        head = out.isEmpty ? "" : out.removeFirst().trimmingCharacters(in: .whitespaces)
        lines = out
    }

    static func unquote(_ text: String) -> String {
        var text = text.trimmingCharacters(in: .whitespaces)
        if text.count >= 2, text.first == "\"", text.last == "\"" { text = String(text.dropFirst().dropLast()) }
        if text.count >= 2, text.first == "`", text.last == "`" { text = String(text.dropFirst().dropLast()) }
        return text
    }
    /// The words of a label: quotes, line breaks, simple HTML and `#35;` codes.
    static func label(_ text: String, width: Int = 32) -> String {
        var text = unquote(text)
        if text.contains("<") {
            text = text.replacingOccurrences(of: #"<br\s*/?>"#, with: "\n", options: [.regularExpression, .caseInsensitive])
            text = text.replacingOccurrences(of: #"</?(b|i|u|em|strong|sub|sup|small|code)>"#, with: "", options: [.regularExpression, .caseInsensitive])
        }
        text = text.replacingOccurrences(of: "\\n", with: "\n")
        if text.contains("#") || text.contains("&") {
            for (code, mark) in [("#quot;", "\""), ("#amp;", "&"), ("#lt;", "<"), ("#gt;", ">"), ("#35;", "#"), ("#59;", ";"), ("#colon;", ":"), ("&quot;", "\""), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " "), ("&amp;", "&")] {
                text = text.replacingOccurrences(of: code, with: mark)
            }
        }
        return DiagramText.wrap(text.trimmingCharacters(in: .whitespacesAndNewlines), width: width)
    }
    /// `fill:#f96,stroke:#333,color:#fff` as Mermaid writes styles.
    static func style(_ text: String, into style: inout DiagramStyle) {
        for pair in text.split(separator: ",") {
            let parts = pair.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: CharacterSet.whitespaces.union(.init(charactersIn: ";"))) }
            guard parts.count == 2 else { continue }
            var hex = parts[1].hasPrefix("#") ? String(parts[1].dropFirst()) : ""
            if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
            let paint: DiagramPaint? = hex.count == 6 ? UInt32(hex, radix: 16).map { .hex($0) } : ["none", "transparent"].contains(parts[1]) ? DiagramPaint.none : nil
            switch parts[0] {
            case "fill": if let paint {
                style.fill = paint
                // Words must stay readable on a fill that was chosen for a light page.
                if case .hex(let value) = paint { style.ink = .hex(brightness(value) > 0.55 ? 0x1D1D1F : 0xFFFFFF) }
            }
            case "stroke": if let paint { style.stroke = paint }
            case "color": if let paint { style.ink = paint }
            case "stroke-dasharray": style.dashed = true
            case "stroke-width": if let width = Double(parts[1].replacingOccurrences(of: "px", with: "")) { style.width = min(max(width, 0.5), 5) }
            default: break
            }
        }
    }
    private static func brightness(_ value: UInt32) -> Double {
        (0.299 * Double(value >> 16 & 255) + 0.587 * Double(value >> 8 & 255) + 0.114 * Double(value & 255)) / 255
    }
    static func direction(_ text: String) -> LayerDirection? {
        switch text.uppercased() { case "TB", "TD": .down; case "BT": .up; case "LR": .right; case "RL": .left; default: nil }
    }
}

struct MermaidDrawing: Sendable { var kind: String, scene: DiagramScene }

@MainActor enum Mermaid {
    private final class Entry { let result: Result<MermaidDrawing, DiagramProblem>; init(_ result: Result<MermaidDrawing, DiagramProblem>) { self.result = result } }
    private static let cache: NSCache<NSString, Entry> = { let cache = NSCache<NSString, Entry>(); cache.countLimit = 80; return cache }()

    /// Each diagram is read and laid out once.
    static func drawing(_ text: String) -> Result<MermaidDrawing, DiagramProblem> {
        if let known = cache.object(forKey: text as NSString) { return known.result }
        let result: Result<MermaidDrawing, DiagramProblem>
        do { result = .success(try read(text)) }
        catch let problem as DiagramProblem { result = .failure(problem) }
        catch { result = .failure(DiagramProblem("This Mermaid diagram could not be rendered.")) }
        cache.setObject(Entry(result), forKey: text as NSString)
        return result
    }
    static func read(_ text: String) throws -> MermaidDrawing {
        guard text.utf8.count <= 24_000 else { throw DiagramProblem.tooLarge }
        let source = MermaidSource(text)
        let word = source.head.split(whereSeparator: { $0 == " " || $0 == ";" }).first.map(String.init) ?? ""
        let kind: String, scene: DiagramScene
        switch word {
        case "graph", "flowchart": kind = "Flowchart"; scene = try GraphDrawing.scene(FlowchartReader.read(source), kind: kind)
        case "sequenceDiagram": kind = "Sequence diagram"; scene = try SequenceDrawing.scene(source)
        case "stateDiagram", "stateDiagram-v2": kind = "State diagram"; scene = try GraphDrawing.scene(StateReader.read(source), kind: kind)
        case "classDiagram", "classDiagram-v2": kind = "Class diagram"; scene = try GraphDrawing.scene(ClassReader.read(source), kind: kind)
        case "erDiagram": kind = "Entity relationship diagram"; scene = try GraphDrawing.scene(EntityReader.read(source), kind: kind)
        case "pie": kind = "Pie chart"; scene = try PieDrawing.scene(source)
        case "gantt": kind = "Gantt chart"; scene = try GanttDrawing.scene(source)
        case "mindmap": kind = "Mind map"; scene = try MindmapDrawing.scene(source)
        case "timeline": kind = "Timeline"; scene = try TimelineDrawing.scene(source)
        default: throw DiagramProblem("This Mermaid diagram could not be rendered: diagrams of the kind “\(word.prefix(40))” are not drawn here.")
        }
        guard scene.size.width < 12_000, scene.size.height < 12_000 else { throw DiagramProblem.tooLarge }
        return MermaidDrawing(kind: source.title.map { "\(kind): \($0)" } ?? kind, scene: scene)
    }
}

/// A ```mermaid block: the drawing with zoom, copy and save, or the source and why it is not drawn.
struct MermaidBlock: View {
    let source: String
    @Local private var zoom: CGFloat = 0
    @Local private var fit: CGFloat = 1
    @Local private var showSource = false

    var body: some View {
        switch Mermaid.drawing(source) {
        case .success(let drawing):
            VStack(alignment: .leading, spacing: 8) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { caption(drawing.kind); Spacer(minLength: 8); tools(drawing.scene) }
                    VStack(alignment: .leading, spacing: 6) { caption(drawing.kind); tools(drawing.scene) }
                }
                DiagramViewport(scene: drawing.scene, zoom: zoom) { fit = $0 }.padding(6).background(Color(nsColor: .textBackgroundColor), in: .rect(cornerRadius: 6))
                More("Diagram source", open: showSource) { RichCodeBlock(language: "mermaid", code: source) }.font(.callout)
            }
            .padding(10).background(Color.group, in: .rect(cornerRadius: 8))
        case .failure(let problem):
            VStack(alignment: .leading, spacing: 6) {
                Text(problem.sentence).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                RichCodeBlock(language: "mermaid", code: source)
            }
        }
    }
    private func caption(_ kind: String) -> some View {
        Text(kind).font(.callout.weight(.medium)).lineLimit(1).help(kind)
    }
    private func tools(_ scene: DiagramScene) -> some View {
        HStack(spacing: 8) {
            DiagramZoom(zoom: $zoom, fit: fit)
            RichCopyButton(text: source, label: "Copy source")
            RichSaveButton(title: "Save as picture", name: "diagram.png", icon: true) { DiagramExport.png(scene) }
        }.buttonStyle(.borderless).controlSize(.small).fixedSize()
    }
}
