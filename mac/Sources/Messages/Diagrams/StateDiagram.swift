// `stateDiagram`: states, start and end, composite states, choices, forks and notes.
import Foundation

struct StateReader {
    private var spec = GraphSpec()
    private var open: [String] = []
    private var note: (id: String, side: String, lines: [String])?
    private var notes = 0

    static func read(_ source: MermaidSource) throws -> GraphSpec {
        var reader = StateReader()
        for line in source.statements {
            try reader.statement(line)
            guard reader.spec.nodes.count <= 220, reader.spec.edges.count <= 320 else { throw DiagramProblem.tooLarge }
        }
        guard reader.open.isEmpty, reader.note == nil else { throw DiagramProblem("This Mermaid diagram could not be rendered: a block is not closed.") }
        // A state with states inside is drawn as its group, not also as a box.
        let groups = Set(reader.spec.groups.map(\.id))
        var spec = GraphSpec()
        spec.direction = reader.spec.direction
        spec.groups = reader.spec.groups
        for node in reader.spec.nodes where !groups.contains(node.id) {
            let at = spec.node(node.id, text: node.text, shape: node.shape, group: node.group)
            spec.nodes[at].style = node.style
        }
        spec.edges = reader.spec.edges
        return spec
    }

    private mutating func state(_ raw: String, start: Bool) throws -> String {
        var name = raw.trimmingCharacters(in: .whitespaces)
        if let mark = name.range(of: ":::") { name = String(name[..<mark.lowerBound]) }
        if name == "[*]" {
            let id = (start ? "start " : "end ") + (open.last ?? "")
            spec.node(id, text: start ? "start" : "end", shape: start ? .dot : .ringDot, group: open.last)
            return id
        }
        guard name.range(of: #"^[\p{L}\p{N}_.\-]+$"#, options: .regularExpression) != nil else { throw DiagramProblem.line(raw) }
        if !spec.groups.contains(where: { $0.id == name }) { spec.node(name, group: open.last) }
        if spec.position(name) != nil, let at = spec.position(name), spec.nodes[at].shape == .rect { spec.nodes[at].shape = .round }
        return name
    }

    private mutating func statement(_ line: String) throws {
        if note != nil {
            if line == "end note" { addNote() } else { note?.lines.append(line) }
            return
        }
        let word = line.prefix { !$0.isWhitespace }
        if word == "direction" {
            guard let direction = MermaidSource.direction(line.dropFirst(9).trimmingCharacters(in: .whitespaces)) else { throw DiagramProblem.line(line) }
            if let group = open.last, let at = spec.groups.firstIndex(where: { $0.id == group }) { spec.groups[at].direction = direction } else { spec.direction = direction }
        } else if ["classDef", "class", "style", "hide", "scale", "accTitle:", "accDescr:"].contains(word) {
        } else if line == "}" {
            guard !open.isEmpty else { throw DiagramProblem.line(line) }
            open.removeLast()
        } else if word == "state" {
            try declaration(line)
        } else if word == "note" {
            guard let match = line.wholeMatch(of: /note\s+(left|right)\s+of\s+([^\s:]+)\s*(?::\s*(.*))?/) else { throw DiagramProblem.line(line) }
            note = (String(match.2), String(match.1), [])
            if let text = match.3 { note?.lines = [String(text)]; addNote() }
        } else if let match = line.wholeMatch(of: /(\[\*\]|[^\s:]+?)\s*-->\s*(\[\*\]|[^\s:]+)\s*(?::\s*(.*))?/) {
            let from = try state(String(match.1), start: true), to = try state(String(match.2), start: false)
            spec.edges.append(GraphEdge(from: from, to: to, label: MermaidSource.label(String(match.3 ?? ""), width: 26)))
        } else if let match = line.wholeMatch(of: /([^\s:]+)\s*(?::\s*(.*))?/) {
            let id = try state(String(match.1), start: true)
            if let text = match.2, let at = spec.position(id) { spec.nodes[at].text = MermaidSource.label(String(text)) }
        } else {
            throw DiagramProblem.line(line)
        }
    }

    private mutating func declaration(_ line: String) throws {
        if let match = line.wholeMatch(of: /state\s+"([^"]*)"\s+as\s+([^\s{]+)\s*(\{)?/) {
            let id = String(match.2), title = MermaidSource.label(String(match.1))
            if match.3 != nil { try group(id, title) } else { spec.node(id, text: title, shape: .round, group: open.last) }
        } else if let match = line.wholeMatch(of: /state\s+([^\s{<]+)\s*<<(choice|fork|join)>>/) {
            let id = String(match.1), kind = match.2
            spec.node(id, text: kind == "choice" ? "" : id, shape: kind == "choice" ? .diamond : .bar, group: open.last)
            if let at = spec.position(id) { spec.nodes[at].shape = kind == "choice" ? .diamond : .bar; spec.nodes[at].text = "" }
        } else if let match = line.wholeMatch(of: /state\s+([^\s{]+)\s*\{/) {
            try group(String(match.1), String(match.1))
        } else if let match = line.wholeMatch(of: /state\s+([^\s{:]+)/) {
            _ = try state(String(match.1), start: true)
        } else {
            throw DiagramProblem.line(line)
        }
    }
    private mutating func group(_ id: String, _ title: String) throws {
        guard open.count < 6, !spec.groups.contains(where: { $0.id == id }) else { throw DiagramProblem.line("state " + id) }
        spec.groups.append(GraphGroup(id: id, title: title, parent: open.last, direction: nil))
        open.append(id)
    }
    private mutating func addNote() {
        guard let note else { return }
        self.note = nil
        notes += 1
        let id = "note \(notes)"
        let at = spec.node(id, text: MermaidSource.label(note.lines.joined(separator: "\n"), width: 30), shape: .note, group: open.last)
        spec.nodes[at].style = DiagramStyle(fill: .note)
        if !spec.groups.contains(where: { $0.id == note.id }) { spec.node(note.id, shape: nil, group: open.last) }
        let left = note.side == "left"
        spec.edges.append(GraphEdge(from: left ? id : note.id, to: left ? note.id : id, dashed: true, head: .none))
    }
}
