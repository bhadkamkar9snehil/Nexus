// `erDiagram`: entities with their attributes, joined with crow's foot ends.
import Foundation

struct EntityReader {
    static func read(_ source: MermaidSource) throws -> GraphSpec {
        var spec = GraphSpec()
        var inside: Int?
        var rows = 0
        func named(_ raw: Substring) -> Int {
            var name = String(raw), title: String?
            if let open = name.firstIndex(of: "["), name.hasSuffix("]") {
                title = MermaidSource.unquote(String(name[name.index(after: open)..<name.index(before: name.endIndex)]))
                name = String(name[..<open])
            }
            name = MermaidSource.unquote(name)
            let at = spec.node(name, text: title)
            if spec.nodes[at].sections.isEmpty { spec.nodes[at].sections = [[]] }
            return at
        }
        let ends: [String: DiagramHead] = ["|o": .zeroOrOne, "o|": .zeroOrOne, "||": .one, "}o": .zeroOrMore, "o{": .zeroOrMore, "}|": .oneOrMore, "|{": .oneOrMore]
        for line in source.statements {
            if let at = inside {
                if line == "}" { inside = nil; continue }
                guard let match = line.wholeMatch(of: /(\S+)\s+(\S+)\s*((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*)?\s*(?:"([^"]*)")?/) else { throw DiagramProblem.line(line) }
                var text = "\(match.1) \(match.2)"
                if let keys = match.3 { text += "  \(keys)" }
                if let comment = match.4, !comment.isEmpty { text += "  \(comment)" }
                spec.nodes[at].sections[0].append(String(text.prefix(90)))
                rows += 1
                guard rows <= 600 else { throw DiagramProblem.tooLarge }
            } else if let match = line.wholeMatch(of: /("[^"]+"|[\p{L}\p{N}_\-\.]+(?:\[[^\]]*\])?)\s*(\|o|\|\||\}o|\}\|)(--|\.\.)(o\||\|\||o\{|\|\{)\s*("[^"]+"|[\p{L}\p{N}_\-\.]+(?:\[[^\]]*\])?)\s*:\s*(.+)/) {
                let from = spec.nodes[named(match.1)].id, to = spec.nodes[named(match.5)].id
                spec.edges.append(GraphEdge(from: from, to: to, label: MermaidSource.label(String(match.6), width: 26), dashed: match.3 == "..",
                                            head: ends[String(match.4)] ?? .none, tail: ends[String(match.2)] ?? .none))
            } else if let match = line.wholeMatch(of: /("[^"]+"|[\p{L}\p{N}_\-\.]+(?:\[[^\]]*\])?)\s*(\{)?\s*(\})?/) {
                let at = named(match.1)
                if match.2 != nil && match.3 == nil { inside = at }
            } else if let match = line.wholeMatch(of: /direction\s+(\w+)/), let direction = MermaidSource.direction(String(match.1)) {
                spec.direction = direction
            } else if !["classDef", "class", "style", "accTitle:", "accDescr:", "title"].contains(line.prefix { !$0.isWhitespace }) {
                throw DiagramProblem.line(line)
            }
            guard spec.nodes.count <= 120, spec.edges.count <= 240 else { throw DiagramProblem.tooLarge }
        }
        guard inside == nil else { throw DiagramProblem("This Mermaid diagram could not be rendered: a block is not closed.") }
        return spec
    }
}
