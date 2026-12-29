// `flowchart` and `graph`: nodes of every shape, links of every kind, subgraphs and styles.
import Foundation

struct FlowchartReader {
    private var spec = GraphSpec()
    private var open: [String] = []
    private var classes: [String: String] = [:]
    private var assigned: [(node: String, style: String, isClass: Bool)] = []

    static func read(_ source: MermaidSource) throws -> GraphSpec {
        var reader = FlowchartReader()
        let head = source.head.split(separator: ";", maxSplits: 1)
        let words = (head.first ?? "").split(separator: " ")
        if words.count > 1 {
            guard let direction = MermaidSource.direction(String(words[1])), words.count == 2 else { throw DiagramProblem.line(source.head) }
            reader.spec.direction = direction
        }
        var statements = head.count > 1 ? split(String(head[1])) : []
        for line in source.statements { statements += split(line) }
        for statement in statements {
            try reader.statement(statement)
            guard reader.spec.nodes.count <= 220, reader.spec.edges.count <= 320 else { throw DiagramProblem.tooLarge }
        }
        guard reader.open.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: a subgraph has no “end”.") }
        reader.applyStyles()
        return reader.spec
    }

    /// Statements on one line are separated by `;`, except inside labels.
    private static func split(_ line: String) -> [String] {
        guard line.contains(";") else { return [line] }
        var out: [String] = [], current = "", depth = 0, quoted = false, piped = false
        for character in line {
            if character == "\"" { quoted.toggle() }
            if !quoted {
                if "[({".contains(character) { depth += 1 }
                if "])}".contains(character) { depth -= 1 }
                if character == "|" { piped.toggle() }
            }
            // `#35;` is the code of a character, not the end of a statement.
            let code = character == ";" && current.range(of: #"#\w+$"#, options: .regularExpression) != nil
            if character == ";", !quoted, !piped, depth <= 0, !code { out.append(current); current = "" } else { current.append(character) }
        }
        out.append(current)
        return out.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private mutating func statement(_ line: String) throws {
        let word = String(line.prefix { !$0.isWhitespace })
        let rest = line.dropFirst(word.count).trimmingCharacters(in: .whitespaces)
        switch word {
        case "subgraph": try subgraph(rest)
        case "end" where rest.isEmpty:
            guard !open.isEmpty else { throw DiagramProblem.line(line) }
            open.removeLast()
        case "direction":
            guard let direction = MermaidSource.direction(rest), let group = open.last, let at = spec.groups.firstIndex(where: { $0.id == group }) else { throw DiagramProblem.line(line) }
            spec.groups[at].direction = direction
        case "classDef":
            let parts = rest.split(separator: " ", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { throw DiagramProblem.line(line) }
            for name in parts[0].split(separator: ",") { classes[String(name)] = parts[1] }
        case "class":
            let parts = rest.split(separator: " ").map(String.init)
            guard parts.count >= 2 else { throw DiagramProblem.line(line) }
            for name in parts.dropLast().joined().split(separator: ",") { assigned.append((String(name), parts.last!.trimmingCharacters(in: .init(charactersIn: ";")), true)) }
        case "style":
            let parts = rest.split(separator: " ", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { throw DiagramProblem.line(line) }
            assigned.append((parts[0], parts[1], false))
        case "linkStyle", "click", "accTitle:", "accDescr:", "accTitle", "accDescr": break
        default: try chain(line)
        }
    }

    private mutating func subgraph(_ rest: String) throws {
        guard open.count < 6 else { throw DiagramProblem.tooLarge }
        var id = rest, title = rest
        if let bracket = rest.firstIndex(of: "["), rest.hasSuffix("]") {
            id = rest[..<bracket].trimmingCharacters(in: .whitespaces)
            title = String(rest[rest.index(after: bracket)..<rest.index(before: rest.endIndex)])
        }
        if id.isEmpty { id = "subgraph-\(spec.groups.count)" }
        id = MermaidSource.unquote(id)
        guard !spec.groups.contains(where: { $0.id == id }) else { throw DiagramProblem.line("subgraph " + rest) }
        spec.groups.append(GraphGroup(id: id, title: MermaidSource.label(title), parent: open.last, direction: nil))
        open.append(id)
    }

    /// `A & B -->|text| C --> D`
    private mutating func chain(_ line: String) throws {
        var scan = FlowScan(line)
        var from = try nodes(&scan, line)
        while !scan.done {
            guard let link = scan.link() else { throw DiagramProblem.line(line) }
            let to = try nodes(&scan, line)
            for a in from { for b in to {
                var edge = link
                edge.from = a; edge.to = b
                spec.edges.append(edge)
                guard spec.edges.count <= 320 else { throw DiagramProblem.tooLarge }
            } }
            from = to
        }
    }
    private mutating func nodes(_ scan: inout FlowScan, _ line: String) throws -> [String] {
        var out: [String] = []
        repeat {
            guard let found = scan.node() else { throw DiagramProblem.line(line) }
            // A subgraph named in a link stands for its whole box.
            if !spec.groups.contains(where: { $0.id == found.id }) {
                spec.node(found.id, text: found.text.map { MermaidSource.label($0) }, shape: found.shape, group: open.last)
            }
            if let style = found.style { assigned.append((found.id, style, true)) }
            out.append(found.id)
        } while scan.take("&")
        return out
    }

    private mutating func applyStyles() {
        for node in spec.nodes.indices {
            if let plain = classes["default"] { MermaidSource.style(plain, into: &spec.nodes[node].style) }
        }
        for item in assigned {
            guard let at = spec.position(item.node), let text = item.isClass ? classes[item.style] : item.style else { continue }
            MermaidSource.style(text, into: &spec.nodes[at].style)
        }
    }
}

/// Walks one statement from left to right.
private struct FlowScan {
    private var rest: Substring
    init(_ text: String) { rest = Substring(text); space() }
    var done: Bool { rest.isEmpty }
    private mutating func space() { rest = rest.drop { $0 == " " || $0 == "\t" } }
    mutating func take(_ prefix: String) -> Bool {
        guard rest.hasPrefix(prefix) else { return false }
        rest = rest.dropFirst(prefix.count); space(); return true
    }

    private static let shapes: [(open: String, close: [(String, DiagramShape)])] = [
        ("(((", [(")))", .doubleCircle)]), ("((", [("))", .circle)]), ("([", [("])", .stadium)]), ("[[", [("]]", .subroutine)]), ("[(", [(")]", .cylinder)]),
        ("{{", [("}}", .hexagon)]), ("[/", [("/]", .parallelogram), ("\\]", .trapezoid)]), ("[\\", [("\\]", .parallelogramBack), ("/]", .trapezoidBack)]),
        ("[", [("]", .rect)]), ("(", [(")", .round)]), ("{", [("}", .diamond)]), (">", [("]", .flag)])]

    mutating func node() -> (id: String, text: String?, shape: DiagramShape?, style: String?)? {
        var id = ""
        var index = rest.startIndex
        func isName(_ c: Character) -> Bool { c.isLetter || c.isNumber || c == "_" }
        while index < rest.endIndex {
            let c = rest[index], next = rest.index(after: index)
            // `-` and `.` belong to a name only between two letters; otherwise a link starts.
            if isName(c) || ((c == "-" || c == ".") && !id.isEmpty && next < rest.endIndex && isName(rest[next])) { id.append(c); index = next }
            else { break }
        }
        guard !id.isEmpty, id != "end" else { return nil }
        rest = rest[index...]
        var text: String?, shape: DiagramShape?
        if let form = Self.shapes.first(where: { rest.hasPrefix($0.open) }) {
            var body = rest.dropFirst(form.open.count)
            var found: (String, DiagramShape)?
            var content = ""
            if body.drop(while: { $0 == " " }).first == "\"" {
                body = body.drop { $0 == " " }.dropFirst()
                guard let quote = body.firstIndex(of: "\"") else { return nil }
                content = String(body[..<quote])
                body = body[body.index(after: quote)...].drop { $0 == " " }
                found = form.close.first { body.hasPrefix($0.0) }
            } else {
                let ends = form.close.compactMap { close in body.range(of: close.0).map { (close, $0.lowerBound) } }
                if let first = ends.min(by: { $0.1 < $1.1 }) {
                    content = String(body[..<first.1]); body = body[first.1...]; found = first.0
                }
            }
            guard let found else { return nil }
            text = content; shape = found.1
            rest = body.dropFirst(found.0.count)
        }
        var style: String?
        if rest.hasPrefix(":::") {
            let name = rest.dropFirst(3).prefix { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
            style = String(name)
            rest = rest.dropFirst(3 + name.count)
        }
        space()
        return (id, text, shape, style)
    }

    private static let whole = #"^([<ox])?(-{2,}[>ox]|-{3,}|={2,}[>ox]|={3,}|-\.+-[>ox]?|~{3,})"#
    private static let worded = #"^([<ox])?(--|-\.|==)(?![-=.>])(.+?)(-{2,}[>ox]|-{3,}|={2,}[>ox]|={3,}|\.+-[>ox]?)"#

    mutating func link() -> GraphEdge? {
        var edge = GraphEdge(from: "", to: "", head: .none)
        var start = "", body = "", text = ""
        if let found = rest.range(of: Self.whole, options: .regularExpression) {
            body = String(rest[found]); rest = rest[found.upperBound...]
        } else if let found = rest.range(of: Self.worded, options: .regularExpression) {
            let match = String(rest[found])
            rest = rest[found.upperBound...]
            var inner = Substring(match)
            if let first = inner.first, "<ox".contains(first) { start = String(first); inner = inner.dropFirst() }
            let opening = inner.prefix(2)
            inner = inner.dropFirst(2)
            guard let close = match.range(of: #"(-{2,}[>ox]|-{3,}|={2,}[>ox]|={3,}|\.+-[>ox]?)$"#, options: .regularExpression) else { return nil }
            body = String(opening) + String(match[close])
            text = String(inner.dropLast(match[close].count))
        } else { return nil }
        if let first = body.first, "<ox".contains(first) { start = String(first); body.removeFirst() }
        let marks: [String: DiagramHead] = ["<": .arrow, ">": .arrow, "o": .circle, "x": .cross]
        edge.tail = marks[start] ?? .none
        if let last = body.last, let head = marks[String(last)] { edge.head = head }
        edge.dashed = body.contains(".")
        edge.thick = body.contains("=")
        edge.hidden = body.hasPrefix("~")
        space()
        if rest.hasPrefix("|") {
            let after = rest.dropFirst()
            guard let end = after.firstIndex(of: "|") else { return nil }
            text = String(after[..<end]); rest = after[after.index(after: end)...]
            space()
        }
        edge.label = text.isEmpty ? "" : MermaidSource.label(text, width: 26)
        return edge
    }
}
