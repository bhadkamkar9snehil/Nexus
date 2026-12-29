// `classDiagram`: classes with members, every relation, cardinalities, namespaces and notes.
import Foundation

struct ClassReader {
    private var spec = GraphSpec()
    private var space: String?
    private var inside: String?
    private var members: [String: (annotation: String, fields: [String], methods: [String])] = [:]
    private var titles: [String: String] = [:]
    private var notes = 0

    static func read(_ source: MermaidSource) throws -> GraphSpec {
        var reader = ClassReader()
        for line in source.statements {
            try reader.statement(line)
            guard reader.spec.nodes.count <= 120, reader.spec.edges.count <= 240, reader.members.values.reduce(0, { $0 + $1.fields.count + $1.methods.count }) <= 600 else { throw DiagramProblem.tooLarge }
        }
        guard reader.inside == nil, reader.space == nil else { throw DiagramProblem("This Mermaid diagram could not be rendered: a block is not closed.") }
        return reader.finished()
    }
    private func finished() -> GraphSpec {
        var spec = spec
        for at in spec.nodes.indices where spec.nodes[at].shape != .note {
            let id = spec.nodes[at].id, own = members[id] ?? ("", [], [])
            var name = titles[id] ?? id
            if !own.annotation.isEmpty { name = "«\(own.annotation)»\n" + name }
            spec.nodes[at].text = name
            spec.nodes[at].sections = [own.fields, own.methods]
        }
        return spec
    }

    /// `Name`, `Name~T~`, `` `Name with spaces` ``.
    private mutating func named(_ raw: String) -> String {
        let text = MermaidSource.unquote(raw)
        let id = String(text.prefix { $0 != "~" })
        spec.node(id, group: space)
        if text.contains("~") { titles[id] = Self.generic(text) }
        return id
    }
    private static func generic(_ text: String) -> String {
        var open = false
        return String(text.map { if $0 == "~" { open.toggle(); return open ? "<" : ">" } else { return $0 } })
    }
    private mutating func add(_ member: String, to id: String) {
        var own = members[id] ?? ("", [], [])
        let text = Self.generic(member.trimmingCharacters(in: .whitespaces))
        if text.hasPrefix("<<"), text.hasSuffix(">>") { own.annotation = String(text.dropFirst(2).dropLast(2)) }
        else if text.contains("(") { own.methods.append(String(text.prefix(80))) }
        else if !text.isEmpty { own.fields.append(String(text.prefix(80))) }
        members[id] = own
    }

    private mutating func statement(_ line: String) throws {
        if let id = inside {
            if line == "}" { inside = nil } else { add(line, to: id) }
            return
        }
        let word = line.prefix { !$0.isWhitespace }
        if line == "}" {
            guard space != nil else { throw DiagramProblem.line(line) }
            space = nil
        } else if word == "direction" {
            guard let direction = MermaidSource.direction(line.dropFirst(9).trimmingCharacters(in: .whitespaces)) else { throw DiagramProblem.line(line) }
            spec.direction = direction
        } else if ["style", "classDef", "cssClass", "click", "link", "callback", "accTitle:", "accDescr:"].contains(word) {
        } else if let match = line.wholeMatch(of: /namespace\s+([^\s{]+)\s*\{/) {
            guard space == nil else { throw DiagramProblem.line(line) }
            space = String(match.1)
            spec.groups.append(GraphGroup(id: String(match.1), title: String(match.1), parent: nil, direction: nil))
        } else if word == "note" {
            guard let match = line.wholeMatch(of: /note\s+(?:for\s+(\S+)\s+)?"([^"]*)"/) else { throw DiagramProblem.line(line) }
            notes += 1
            let id = "note \(notes)"
            let at = spec.node(id, text: MermaidSource.label(String(match.2)), shape: .note, group: space)
            spec.nodes[at].style = DiagramStyle(fill: .note)
            if let target = match.1 { let other = named(String(target)); spec.edges.append(GraphEdge(from: id, to: other, dashed: true, head: .none)) }
        } else if let match = line.wholeMatch(of: /class\s+([^\s{\[:]+)\s*(?:\["([^"]*)"\])?\s*(?::::[\w-]+)?\s*(\{)?\s*(\})?/) {
            let id = named(String(match.1))
            if let title = match.2 { titles[id] = String(title) }
            if match.3 != nil && match.4 == nil { inside = id }
        } else if let match = line.wholeMatch(of: /<<(\w+)>>\s+(\S+)/) {
            add("<<\(match.1)>>", to: named(String(match.2)))
        } else if let match = line.wholeMatch(of: /([^\s"]+)\s*(?:"([^"]*)")?\s*(<\||\*|o|<)?(--|\.\.)(\|>|\*|o|>)?\s*(?:"([^"]*)")?\s*([^\s":]+)\s*(?::\s*(.*))?/) {
            let from = named(String(match.1)), to = named(String(match.7))
            let heads: [String: DiagramHead] = ["<|": .triangle, "|>": .triangle, "*": .diamond, "o": .hollowDiamond, "<": .open, ">": .open]
            var edge = GraphEdge(from: from, to: to, label: MermaidSource.label(String(match.8 ?? ""), width: 26), dashed: match.4 == "..",
                                 head: match.5.flatMap { heads[String($0)] } ?? .none, tail: match.3.flatMap { heads[String($0)] } ?? .none)
            edge.fromText = String(match.2 ?? ""); edge.toText = String(match.6 ?? "")
            spec.edges.append(edge)
        } else if let match = line.wholeMatch(of: /([^\s:]+)\s*:\s*(.+)/) {
            add(String(match.2), to: named(String(match.1)))
        } else {
            throw DiagramProblem.line(line)
        }
    }
}
