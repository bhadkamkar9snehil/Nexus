// Markdown of a message, read once into blocks. Same block rules as monitor-ui/rich-message.tsx, plus nested lists.
import Foundation

enum RichBlock: Sendable {
    case paragraph(AttributedString)
    case heading(Int, AttributedString)
    case rule
    case code(language: String, text: String)
    indirect case quote(callout: String?, blocks: [RichBlock])
    indirect case list([RichListItem])
    case table(RichTable)
    case image(alt: String, url: String)
    case media(label: String, url: String)
    case svg(String)
    case drawio(String)
    case mermaid(String)

    /// Roughly how much there is to lay out, so that a huge message is shown in parts.
    var weight: Int {
        switch self {
        case .paragraph(let text), .heading(_, let text): text.characters.count + 40
        case .code(_, let text): min(text.utf8.count, 600) + 200
        case .quote(_, let blocks): blocks.reduce(40) { $0 + $1.weight }
        case .list(let items): items.reduce(0) { total, item in total + item.blocks.reduce(40) { $0 + $1.weight } }
        case .table(let table): min(table.rows.count, RichTable.shown) * 150 + 200
        case .rule: 40
        case .image, .media, .svg, .drawio, .mermaid: 2000
        }
    }
}
struct RichListItem: Sendable { var marker: String, checked: Bool?, blocks: [RichBlock] }
struct RichTable: Sendable {
    static let shown = 50
    enum Align: Sendable { case leading, center, trailing }
    var header: [AttributedString], aligns: [Align], rows: [[AttributedString]]
}

/// Reads line by line; every loop moves forward, and nesting stops at a fixed depth, so any text ends.
struct MarkupParser {
    private var lines: [Substring]
    private var at = 0
    private let depth: Int
    /// Endings already looked for and not found, so that a thousand openings do not search the text a thousand times.
    private var unclosed: [String: Int] = [:]

    private init(lines: [Substring], depth: Int) { self.lines = lines; self.depth = depth }

    static func parse(_ text: String) -> [RichBlock] {
        let unified = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        var parser = MarkupParser(lines: unified.split(separator: "\n", omittingEmptySubsequences: false), depth: 0)
        return parser.blocks()
    }
    private static func nested(_ lines: [Substring], _ depth: Int) -> [RichBlock] {
        var parser = MarkupParser(lines: lines, depth: depth)
        return parser.blocks()
    }

    private mutating func blocks() -> [RichBlock] {
        var out: [RichBlock] = []
        var paragraph: [Substring] = []
        func flush() {
            guard !paragraph.isEmpty else { return }
            out += InlineMarkup.paragraphs(paragraph.joined(separator: "\n"))
            paragraph = []
        }
        while at < lines.count {
            let line = lines[at], trimmed = line.drop { $0 == " " || $0 == "\t" }
            if trimmed.isEmpty { flush(); at += 1 }
            else if let fence = fence(trimmed) { flush(); out.append(fence) }
            else if let markup = markup(line) { flush(); out += markup }
            else if let (level, title) = Self.heading(trimmed) { flush(); out.append(.heading(level, InlineMarkup.text(String(title)))); at += 1 }
            else if Self.isRule(trimmed) { flush(); out.append(.rule); at += 1 }
            else if let table = table() { flush(); out.append(.table(table)) }
            else if trimmed.first == ">", depth < 6 { flush(); out += quote() }
            else if Self.marker(line) != nil, depth < 6 { flush(); out += list() }
            else { paragraph.append(line); at += 1 }
        }
        flush()
        return out
    }

    // MARK: Fenced code

    private mutating func fence(_ trimmed: Substring) -> RichBlock? {
        guard let mark = trimmed.first, mark == "`" || mark == "~" else { return nil }
        let count = trimmed.prefix { $0 == mark }.count
        let info = trimmed.dropFirst(count).trimmingCharacters(in: .whitespaces)
        guard count >= 3, !(mark == "`" && info.contains("`")) else { return nil }
        let closes = { (line: Substring) -> Bool in
            let body = line.drop { $0 == " " || $0 == "\t" }
            return body.prefix { $0 == mark }.count >= count && body.allSatisfy { $0 == mark || $0 == " " || $0 == "\t" }
        }
        // A fence that never closes stays ordinary text, as on Windows.
        let kind = String(mark)
        if let shortest = unclosed[kind], count >= shortest { return nil }
        guard let end = lines.indices.dropFirst(at + 1).first(where: { closes(lines[$0]) }) else { unclosed[kind] = count; return nil }
        let indent = lines[at].count - trimmed.count
        let body = lines[(at + 1)..<end].map { line in
            line.dropFirst(min(indent, line.prefix { $0 == " " || $0 == "\t" }.count))
        }.joined(separator: "\n")
        at = end + 1
        let language = info.split(separator: " ").first.map { $0.lowercased() } ?? ""
        if language == "mermaid" { return .mermaid(body) }
        if language == "svg" || (language == "xml" && body.drop(while: \.isWhitespace).hasPrefix("<svg")) { return .svg(body) }
        if language == "drawio" || language == "mxfile" || ((language == "xml" || language == "") && (body.contains("<mxfile") || body.contains("<mxGraphModel"))) { return .drawio(body) }
        return .code(language: language, text: body)
    }

    // MARK: SVG and Draw.io written straight into the text

    private mutating func markup(_ line: Substring) -> [RichBlock]? {
        guard line.contains("<") else { return nil }
        for tag in ["svg", "mxfile", "mxGraphModel"] {
            guard let open = line.range(of: "<" + tag, options: .caseInsensitive) else { continue }
            if let next = line[open.upperBound...].first, !(next == " " || next == ">" || next == "\t") { continue }
            // Code written inline, such as `<svg></svg>`, is text.
            if line[..<open.lowerBound].filter({ $0 == "`" }).count % 2 == 1 || unclosed[tag] != nil { continue }
            let close = "</" + tag + ">"
            var end = at, found: Range<Substring.Index>?
            while end < lines.count {
                let part = end == at ? lines[end][open.lowerBound...] : lines[end]
                if let range = part.range(of: close, options: .caseInsensitive) { found = range; break }
                end += 1
            }
            guard let found else { unclosed[tag] = at; continue }
            var xml = [end == at ? lines[end][open.lowerBound..<found.upperBound] : lines[end][..<found.upperBound]]
            if end > at { xml = [lines[at][open.lowerBound...]] + lines[(at + 1)..<end] + xml }
            var out: [RichBlock] = []
            let before = String(line[..<open.lowerBound]), after = lines[end][found.upperBound...]
            if !before.trimmingCharacters(in: .whitespaces).isEmpty { out += InlineMarkup.paragraphs(before) }
            let body = xml.joined(separator: "\n")
            out.append(tag == "svg" ? .svg(body) : .drawio(body))
            if after.allSatisfy(\.isWhitespace) { at = end + 1 } else { lines[end] = after; at = end }
            return out
        }
        return nil
    }

    // MARK: Headings, rules, tables

    private static func heading(_ line: Substring) -> (Int, Substring)? {
        let level = line.prefix { $0 == "#" }.count, rest = line.dropFirst(level)
        guard (1...6).contains(level), rest.first == " " || rest.first == "\t" else { return nil }
        var title = rest.drop { $0 == " " || $0 == "\t" }
        while title.last == "#" || title.last == " " { title = title.dropLast() }
        return (level, title)
    }
    private static func isRule(_ line: Substring) -> Bool {
        var mark: Character?, count = 0
        for character in line {
            if character == " " || character == "\t" { continue }
            guard character == "-" || character == "*" || character == "_", mark == nil || mark == character else { return false }
            mark = character; count += 1
        }
        return count >= 3
    }
    private static func cells(_ line: Substring) -> [String] {
        var text = line.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("|") { text.removeFirst() }
        if text.hasSuffix("|"), !text.hasSuffix("\\|") { text.removeLast() }
        var out: [String] = [], cell = "", escaped = false
        for character in text {
            if escaped { cell += character == "|" ? "|" : "\\" + String(character); escaped = false }
            else if character == "\\" { escaped = true }
            else if character == "|" { out.append(cell); cell = "" }
            else { cell.append(character) }
        }
        if escaped { cell += "\\" }
        out.append(cell)
        return out.map { $0.trimmingCharacters(in: .whitespaces) }
    }
    private static func isSeparator(_ line: Substring) -> Bool {
        guard line.contains("|") else { return false }
        return cells(line).allSatisfy { cell in
            var body = Substring(cell)
            if body.first == ":" { body = body.dropFirst() }
            if body.last == ":" { body = body.dropLast() }
            return body.count >= 1 && body.allSatisfy { $0 == "-" }
        }
    }
    private mutating func table() -> RichTable? {
        guard at + 1 < lines.count, lines[at].contains("|"), Self.isSeparator(lines[at + 1]) else { return nil }
        // A table of hundreds of columns is not one anybody can read; it stays text.
        let header = Self.cells(lines[at])
        guard header.count <= 24 else { return nil }
        let aligns: [RichTable.Align] = Self.cells(lines[at + 1]).map { $0.hasPrefix(":") && $0.hasSuffix(":") ? .center : $0.hasSuffix(":") ? .trailing : .leading }
        at += 2
        var rows: [[AttributedString]] = []
        while at < lines.count, lines[at].contains("|") {
            let cells = Self.cells(lines[at])
            rows.append(header.indices.map { InlineMarkup.text($0 < cells.count ? cells[$0] : "") })
            at += 1
        }
        return RichTable(header: header.map(InlineMarkup.text), aligns: header.indices.map { $0 < aligns.count ? aligns[$0] : .leading }, rows: rows)
    }

    // MARK: Quotes and lists

    private mutating func quote() -> [RichBlock] {
        var inner: [Substring] = []
        while at < lines.count {
            var line = lines[at].drop { $0 == " " || $0 == "\t" }
            guard line.first == ">" else { break }
            line = line.dropFirst()
            if line.first == " " { line = line.dropFirst() }
            inner.append(line)
            at += 1
        }
        var callout: String?
        if let first = inner.first, first.hasPrefix("[!"), let close = first.firstIndex(of: "]") {
            let kind = first[first.index(first.startIndex, offsetBy: 2)..<close].lowercased()
            if ["note", "tip", "important", "warning", "caution"].contains(kind) {
                callout = kind
                inner[0] = first[first.index(after: close)...].drop { $0 == " " }
            }
        }
        // A very long quote or list is several blocks, so that a huge message can be shown in parts.
        let blocks = Self.nested(inner, depth + 1)
        return stride(from: 0, to: max(blocks.count, 1), by: 8).map { start in
            .quote(callout: start == 0 ? callout : nil, blocks: Array(blocks[start..<min(start + 8, blocks.count)]))
        }
    }

    private struct Marker { var indent: Int, width: Int, ordered: Bool, label: String }
    private static func marker(_ line: Substring) -> Marker? {
        let indent = width(line.prefix { $0 == " " || $0 == "\t" }), body = line.drop { $0 == " " || $0 == "\t" }
        if let first = body.first, "-*+".contains(first), body.dropFirst().first == " " || body.dropFirst().first == "\t" {
            return Marker(indent: indent, width: 2, ordered: false, label: "•")
        }
        let digits = body.prefix { $0.isASCII && $0.isNumber }
        let after = body.dropFirst(digits.count)
        guard !digits.isEmpty, digits.count <= 9, after.first == "." || after.first == ")", after.dropFirst().first == " " else { return nil }
        return Marker(indent: indent, width: digits.count + 2, ordered: true, label: digits + ".")
    }
    private static func width(_ indent: Substring) -> Int { indent.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } }

    private mutating func list() -> [RichBlock] {
        guard let first = Self.marker(lines[at]) else { at += 1; return [] }
        var items: [RichListItem] = []
        while at < lines.count, let marker = Self.marker(lines[at]), marker.indent <= first.indent + 1, marker.ordered == first.ordered, !Self.isRule(lines[at].drop { $0 == " " }) {
            var text = lines[at].drop { $0 == " " || $0 == "\t" }.dropFirst(marker.width).drop { $0 == " " }
            var checked: Bool?
            if let box = text.prefix(4).count == 4 ? String(text.prefix(4)) : nil, ["[ ] ", "[x] ", "[X] "].contains(box) {
                checked = box != "[ ] "
                text = text.dropFirst(4)
            }
            var inner = [text]
            at += 1
            // Lines that are indented further, and unindented lines that just continue the text, belong to this item.
            while at < lines.count {
                let line = lines[at], trimmed = line.drop { $0 == " " || $0 == "\t" }
                let indent = Self.width(line.prefix { $0 == " " || $0 == "\t" })
                if trimmed.isEmpty {
                    guard at + 1 < lines.count, Self.width(lines[at + 1].prefix { $0 == " " || $0 == "\t" }) >= marker.indent + 2, !lines[at + 1].allSatisfy(\.isWhitespace) else { break }
                    inner.append(""); at += 1
                } else if indent >= marker.indent + 2 {
                    inner.append(line.drop { $0 == " " || $0 == "\t" }.startIndex == line.startIndex ? line : line.dropFirst(min(marker.indent + marker.width, line.prefix { $0 == " " || $0 == "\t" }.count)))
                    at += 1
                } else if Self.marker(line) == nil, Self.heading(trimmed) == nil, !Self.isRule(trimmed), trimmed.first != ">", trimmed.first != "`", !trimmed.contains("|"), !(inner.last?.isEmpty ?? true) {
                    inner.append(trimmed); at += 1
                } else { break }
            }
            items.append(RichListItem(marker: marker.label, checked: checked, blocks: Self.nested(inner, depth + 1)))
            while at + 1 < lines.count, lines[at].allSatisfy(\.isWhitespace), let next = Self.marker(lines[at + 1]), next.ordered == first.ordered { at += 1 }
        }
        return stride(from: 0, to: items.count, by: 40).map { .list(Array(items[$0..<min($0 + 40, items.count)])) }
    }
}
