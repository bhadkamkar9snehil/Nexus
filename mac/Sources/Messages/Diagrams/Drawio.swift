// Draw.io files written into a message: boxes, arrows and their words, as monitor-ui/rich-message.tsx draws them.
import SwiftUI

private struct DrawioCell { var id: String, label: String, parent: String, vertex: Bool, edge: Bool, style: [String: String], flags: Set<String>, frame: CGRect, points: [(String, CGPoint)], source: String?, target: String? }

enum Drawio {
    static func scene(_ xml: String, depth: Int = 0) -> (scene: DiagramScene, nodes: Int)? {
        guard xml.utf8.count < 1_000_000, depth < 2, !xml.contains("<!DOCTYPE"), !xml.contains("<!ENTITY"),
              let document = try? XMLDocument(xmlString: xml, options: .nodeLoadExternalEntitiesNever), let root = document.rootElement() else { return nil }
        guard let model = first(root, "mxGraphModel") else {
            // A saved file holds its page packed: base64, deflate, then percent codes.
            guard let text = first(root, "diagram")?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
            if text.hasPrefix("<") { return scene(text, depth: depth + 1) }
            guard let packed = Data(base64Encoded: text), packed.count < 300_000,
                  let data = try? (packed as NSData).decompressed(using: .zlib) as Data, data.count < 2_000_000,
                  let inner = String(decoding: data, as: UTF8.self).removingPercentEncoding else { return nil }
            return scene(inner, depth: depth + 1)
        }
        var cells: [DrawioCell] = []
        var queue = [model]
        while let element = queue.popLast() {
            if element.name == "mxCell" { cells.append(cell(element)); if cells.count > 1500 { return nil } }
            else { queue.append(contentsOf: (element.children ?? []).reversed().compactMap { $0 as? XMLElement }) }
        }
        return draw(cells)
    }
    private static func first(_ root: XMLElement, _ name: String) -> XMLElement? {
        if root.name == name { return root }
        for child in root.children ?? [] { if let element = child as? XMLElement, let found = first(element, name) { return found } }
        return nil
    }
    private static func cell(_ element: XMLElement) -> DrawioCell {
        func value(_ node: XMLElement?, _ name: String) -> String? { node?.attribute(forName: name)?.stringValue }
        func number(_ node: XMLElement?, _ name: String, _ otherwise: Double = 0) -> Double { value(node, name).flatMap(Double.init).flatMap { abs($0) < 1e6 ? $0 : nil } ?? otherwise }
        var style: [String: String] = [:], flags = Set<String>()
        for part in (value(element, "style") ?? "").split(separator: ";") {
            let pair = part.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            if pair.count == 1 { flags.insert(pair[0]) } else { style[pair[0]] = pair[1] }
        }
        let geometry = (element.children ?? []).compactMap { $0 as? XMLElement }.first { $0.name == "mxGeometry" }
        var points: [(String, CGPoint)] = []
        for child in (geometry?.children ?? []).compactMap({ $0 as? XMLElement }) {
            if child.name == "mxPoint" { points.append((value(child, "as") ?? "", CGPoint(x: number(child, "x"), y: number(child, "y")))) }
            if child.name == "Array", value(child, "as") == "points" {
                for point in (child.children ?? []).compactMap({ $0 as? XMLElement }).prefix(100) { points.append(("", CGPoint(x: number(point, "x"), y: number(point, "y")))) }
            }
        }
        var label = value(element, "value") ?? ""
        label = label.replacingOccurrences(of: #"<br\s*/?>|</div>|</p>"#, with: "\n", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
        for (code, mark) in [("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">")] { label = label.replacingOccurrences(of: code, with: mark) }
        let frame = CGRect(x: number(geometry, "x"), y: number(geometry, "y"), width: abs(number(geometry, "width", 120)), height: abs(number(geometry, "height", 48)))
        return DrawioCell(id: value(element, "id") ?? "", label: DiagramText.wrap(String(label.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300)), width: 40),
                          parent: value(element, "parent") ?? "1", vertex: value(element, "vertex") == "1" && geometry != nil, edge: value(element, "edge") == "1",
                          style: style, flags: flags, frame: frame, points: points, source: value(element, "source"), target: value(element, "target"))
    }
    private static func paint(_ value: String?, _ otherwise: DiagramPaint) -> DiagramPaint {
        guard let value else { return otherwise }
        if value == "none" { return .none }
        guard value.hasPrefix("#"), value.count == 7, let hex = UInt32(value.dropFirst(), radix: 16) else { return otherwise }
        return .hex(hex)
    }
    private static func draw(_ cells: [DrawioCell]) -> (scene: DiagramScene, nodes: Int)? {
        let vertices = Dictionary(cells.filter(\.vertex).map { ($0.id, $0) }) { $1 }
        /// Boxes inside a group are placed relative to it.
        func origin(_ id: String) -> CGPoint {
            var out = CGPoint.zero, at = id, seen = Set<String>()
            while let cell = vertices[at], seen.insert(at).inserted { out = out + cell.frame.origin; at = cell.parent }
            return out
        }
        let frames = Dictionary(uniqueKeysWithValues: vertices.map { ($0.key, CGRect(origin: origin($0.key), size: $0.value.frame.size)) })
        var scene = DiagramScene(), words: [(String, CGPoint, DiagramPaint)] = [], spoken: [String] = []
        for edge in cells where edge.edge {
            let offset = vertices[edge.parent] != nil ? origin(edge.parent) : .zero
            var points = edge.points.filter { $0.0 != "offset" }.sorted { ($0.0 == "sourcePoint" ? 0 : $0.0 == "targetPoint" ? 2 : 1) < ($1.0 == "sourcePoint" ? 0 : $1.0 == "targetPoint" ? 2 : 1) }
            let source = edge.source.flatMap { frames[$0] }, target = edge.target.flatMap { frames[$0] }
            if source != nil { points.removeAll { $0.0 == "sourcePoint" } }
            if target != nil { points.removeAll { $0.0 == "targetPoint" } }
            var line = points.map { $0.1 + offset }
            if let source { line.insert(source.center, at: 0) }
            if let target { line.append(target.center) }
            guard line.count > 1 else { continue }
            // An arrow stops at the border of its box, so that its head can be seen.
            func border(_ box: CGRect, _ toward: CGPoint) -> CGPoint {
                let dx = toward.x - box.midX, dy = toward.y - box.midY
                let t = min(dx == 0 ? .infinity : box.width / 2 / abs(dx), dy == 0 ? .infinity : box.height / 2 / abs(dy))
                return t < 1 ? CGPoint(x: box.midX + dx * t, y: box.midY + dy * t) : box.center
            }
            if let source { line[0] = border(source, line[1]) }
            if let target { line[line.count - 1] = border(target, line[line.count - 2]) }
            let style = DiagramStyle(fill: .none, stroke: paint(edge.style["strokeColor"].flatMap { $0 == "none" ? nil : $0 }, .line), dashed: edge.style["dashed"] == "1", width: 1.5)
            scene.line(line, head: edge.style["endArrow"] == "none" ? .none : .arrow, style: style)
            if !edge.label.isEmpty { words.append((edge.label, line[line.count / 2], .text)) }
            spoken.append("\(vertices[edge.source ?? ""]?.label ?? "?") to \(vertices[edge.target ?? ""]?.label ?? "?")\(edge.label.isEmpty ? "" : ", " + edge.label)")
        }
        var lines = scene.items
        scene.items = []
        var nodes = 0
        for cell in cells where cell.vertex {
            guard let frame = frames[cell.id] else { continue }
            nodes += 1
            let shape: DiagramShape = cell.flags.contains("ellipse") || cell.style["shape"] == "ellipse" ? .circle
                : cell.flags.contains("rhombus") || cell.style["shape"] == "rhombus" ? .diamond : cell.style["rounded"] == "1" ? .round : .rect
            let fill = paint(cell.style["fillColor"], cell.flags.contains("text") ? .none : .node)
            var ink = paint(cell.style["fontColor"], .text)
            if case .hex(let value) = fill, cell.style["fontColor"] == nil {
                ink = .hex((299 * Int(value >> 16 & 255) + 587 * Int(value >> 8 & 255) + 114 * Int(value & 255)) / 1000 > 140 ? 0x0F172A : 0xFFFFFF)
            }
            scene.box(shape, frame, DiagramStyle(fill: fill, stroke: paint(cell.style["strokeColor"], cell.flags.contains("text") ? .none : .line), width: 1.3))
            if !cell.label.isEmpty { scene.text(cell.label, frame.center, paint: ink) }
        }
        lines.insert(contentsOf: scene.items, at: 0)
        scene.items = lines
        for (text, at, ink) in words { scene.text(text, CGPoint(x: at.x, y: at.y - 8), size: 11, paint: ink) }
        guard !scene.items.isEmpty else { return nil }
        scene.spoken = "Draw.io diagram. " + (spoken.isEmpty ? cells.filter(\.vertex).map(\.label).filter { !$0.isEmpty } : spoken).prefix(100).joined(separator: ". ")
        let fitted = scene.fitted(margin: 24)
        guard fitted.size.width < 12_000, fitted.size.height < 12_000 else { return nil }
        return (fitted, nodes)
    }
}

struct RichDrawio: View {
    let xml: String
    @Local private var zoom: CGFloat = 0
    @Local private var fit: CGFloat = 1
    @Local private var source = false
    @Local private var read: (scene: DiagramScene, nodes: Int)?
    @Local private var tried = false

    var body: some View {
        if let read {
            VStack(alignment: .leading, spacing: 8) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { Text("Draw.io diagram (\(Words.many(read.nodes, "node")))").font(.callout.weight(.medium)); Spacer(minLength: 8); tools(read.scene) }
                    VStack(alignment: .leading, spacing: 6) { Text("Draw.io diagram (\(Words.many(read.nodes, "node")))").font(.callout.weight(.medium)); tools(read.scene) }
                }
                if source { RichCodeBlock(language: "drawio", code: xml) }
                else { DiagramViewport(scene: read.scene, zoom: zoom) { fit = $0 }.padding(6).background(Color(nsColor: .textBackgroundColor), in: .rect(cornerRadius: 6)) }
            }
            .padding(10).background(Color.group, in: .rect(cornerRadius: 8))
        } else if tried {
            RichCodeBlock(language: "drawio", code: xml)
        } else {
            Color.clear.frame(height: 1).onAppear { read = Drawio.scene(xml); tried = true }
        }
    }
    private func tools(_ scene: DiagramScene) -> some View {
        HStack(spacing: 8) {
            if !source { DiagramZoom(zoom: $zoom, fit: fit) }
            Button(source ? "Preview" : "Source", systemImage: source ? "eye" : "chevron.left.forwardslash.chevron.right") { source.toggle() }
            RichCopyButton(text: xml, label: "Copy XML")
            RichSaveButton(title: "Save .drawio", name: "diagram.drawio", icon: true) { Data(xml.utf8) }
        }.buttonStyle(.borderless).controlSize(.small).fixedSize()
    }
}
