// `sequenceDiagram`: who says what to whom, top to bottom, with notes, activations and loop/alt/opt/par frames.
import SwiftUI

struct SequenceDrawing {
    private struct Participant { var id: String, label: String, actor = false }
    private struct Message { var from: Int, to: Int, text: String, dashed: Bool, head: DiagramHead, both: Bool, number: Int? }
    private enum Step {
        case message(Message)
        case note(text: String, from: Int, to: Int, side: Int) // side: -1 left of, 0 over, 1 right of
        case open(kind: String, label: String)
        case divide(label: String)
        case close
        case activate(Int, Bool)
    }
    private var people: [Participant] = []
    private var steps: [Step] = []
    private var boxes: [(label: String, members: [Int])] = []
    private var inBox = false
    private var frames: [String] = []
    private var number: Int?
    private var step = 1
    private var title: String?

    static func scene(_ source: MermaidSource) throws -> DiagramScene {
        var reader = SequenceDrawing()
        for line in source.statements {
            for part in line.contains(":") ? [line] : line.components(separatedBy: ";") where !part.isEmpty { try reader.read(part) }
            guard reader.people.count <= 24, reader.steps.count <= 260 else { throw DiagramProblem.tooLarge }
        }
        guard reader.frames.isEmpty, !reader.inBox else { throw DiagramProblem("This Mermaid diagram could not be rendered: a block has no “end”.") }
        guard !reader.people.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has nothing to show.") }
        return reader.draw()
    }

    private mutating func person(_ raw: some StringProtocol, label: String? = nil, actor: Bool? = nil) -> Int {
        let id = raw.trimmingCharacters(in: .whitespaces)
        let at = people.firstIndex { $0.id == id } ?? {
            people.append(Participant(id: id, label: MermaidSource.label(id, width: 22)))
            if inBox { boxes[boxes.count - 1].members.append(people.count - 1) }
            return people.count - 1
        }()
        if let label { people[at].label = MermaidSource.label(label, width: 22) }
        if let actor { people[at].actor = actor }
        return at
    }

    private mutating func read(_ line: String) throws {
        let word = String(line.prefix { !$0.isWhitespace && $0 != ":" })
        let rest = line.dropFirst(word.count).trimmingCharacters(in: .whitespaces)
        switch word {
        case "participant", "actor":
            if let found = rest.range(of: " as ") { _ = person(rest[..<found.lowerBound], label: String(rest[found.upperBound...]), actor: word == "actor") }
            else if !rest.isEmpty, !rest.contains("@{") { _ = person(rest, actor: word == "actor") }
            else { throw DiagramProblem.line(line) }
        case "autonumber":
            let parts = rest.split(separator: " ").map { Int($0) }
            if rest == "off" { number = nil }
            else if parts.allSatisfy({ $0 != nil }) { number = parts.first.flatMap { $0 } ?? 1; step = parts.dropFirst().first.flatMap { $0 } ?? 1 }
            else { throw DiagramProblem.line(line) }
        case "title", "title:": title = rest.hasPrefix(":") ? String(rest.dropFirst()).trimmingCharacters(in: .whitespaces) : rest
        case "activate": steps.append(.activate(person(rest), true))
        case "deactivate": steps.append(.activate(person(rest), false))
        case "Note", "note":
            guard let match = rest.wholeMatch(of: /(left of|right of|over)\s+([^:]+):\s*(.*)/) else { throw DiagramProblem.line(line) }
            let names = match.2.split(separator: ",")
            guard let first = names.first, names.count <= 2 else { throw DiagramProblem.line(line) }
            let a = person(first), b = names.count > 1 ? person(names[1]) : a
            steps.append(.note(text: MermaidSource.label(String(match.3), width: 30), from: min(a, b), to: max(a, b), side: match.1 == "left of" ? -1 : match.1 == "over" ? 0 : 1))
        case "loop", "alt", "opt", "par", "critical", "break", "rect":
            guard frames.count < 6 else { throw DiagramProblem.tooLarge }
            frames.append(word)
            steps.append(.open(kind: word, label: word == "rect" ? "" : MermaidSource.label(rest, width: 40)))
        case "else" where frames.last == "alt", "and" where frames.last == "par", "option" where frames.last == "critical":
            steps.append(.divide(label: MermaidSource.label(rest, width: 40)))
        case "box":
            guard !inBox else { throw DiagramProblem.line(line) }
            let colour = rest.prefix { !$0.isWhitespace }
            let isColour = colour.hasPrefix("rgb") || ["transparent", "aqua", "grey", "gray", "green", "blue", "red", "yellow", "purple", "orange", "pink"].contains(colour.lowercased())
            let label = colour.hasPrefix("rgb") ? String(rest.drop { $0 != ")" }.dropFirst()) : isColour ? String(rest.dropFirst(colour.count)) : rest
            boxes.append((MermaidSource.label(label), []))
            inBox = true
        case "end":
            if inBox { inBox = false }
            else if !frames.isEmpty { frames.removeLast(); steps.append(.close) }
            else { throw DiagramProblem.line(line) }
        case "link", "links", "accTitle", "accDescr": break
        default: try message(line)
        }
    }

    private mutating func message(_ line: String) throws {
        let arrows: [(String, Bool, DiagramHead, Bool)] = [
            ("<<-->>", true, .arrow, true), ("<<->>", false, .arrow, true), ("-->>", true, .arrow, false), ("->>", false, .arrow, false),
            ("--x", true, .cross, false), ("-x", false, .cross, false), ("--)", true, .open, false), ("-)", false, .open, false),
            ("-->", true, .none, false), ("->", false, .none, false)]
        let colon = line.firstIndex(of: ":") ?? line.endIndex
        let head = line[..<colon]
        // The first arrow in the line; where two start at the same place, the longer one.
        var found: (arrow: (String, Bool, DiagramHead, Bool), range: Range<Substring.Index>)?
        for arrow in arrows {
            guard let range = head.range(of: arrow.0) else { continue }
            if let best = found, range.lowerBound > best.range.lowerBound || (range.lowerBound == best.range.lowerBound && arrow.0.count <= best.arrow.0.count) { continue }
            found = (arrow, range)
        }
        guard let (arrow, range) = found, colon < line.endIndex else { throw DiagramProblem.line(line) }
        let from = head[..<range.lowerBound].trimmingCharacters(in: .whitespaces)
        var to = head[range.upperBound...].trimmingCharacters(in: .whitespaces)
        var activation: Bool?
        if to.hasPrefix("+") { activation = true; to.removeFirst() } else if to.hasPrefix("-") { activation = false; to.removeFirst() }
        guard !from.isEmpty, !to.isEmpty else { throw DiagramProblem.line(line) }
        let a = person(from), b = person(to)
        steps.append(.message(Message(from: a, to: b, text: MermaidSource.label(String(line[line.index(after: colon)...]), width: 40), dashed: arrow.1, head: arrow.2, both: arrow.3, number: number)))
        if number != nil { number! += step }
        if activation == true { steps.append(.activate(b, true)) }
        if activation == false { steps.append(.activate(a, false)) }
    }

    // MARK: Drawing

    private func draw() -> DiagramScene {
        let widths = people.map { max(80, DiagramText.measure($0.label).width + 24) }
        var gaps = [CGFloat](repeating: 0, count: people.count)
        for index in people.indices.dropFirst() { gaps[index] = (widths[index - 1] + widths[index]) / 2 + 24 }
        // Columns move apart until every message and note fits between its ends.
        var spans: [(Int, Int, CGFloat)] = []
        for case .message(let message) in steps {
            let width = DiagramText.measure(message.text, size: 11).width + (message.number == nil ? 26 : 52)
            if message.from == message.to { if message.from + 1 < people.count { spans.append((message.from, message.from + 1, width + 30)) } }
            else { spans.append((min(message.from, message.to), max(message.from, message.to), width)) }
        }
        for case .note(let text, let from, let to, let side) in steps {
            let width = DiagramText.measure(text, size: 11).width + 28
            if side == 1, from + 1 < people.count { spans.append((from, from + 1, width + 16)) }
            if side == -1, from > 0 { spans.append((from - 1, from, width + 16)) }
            if side == 0, from != to { spans.append((from, to, width - 20)) }
        }
        for (a, b, width) in spans.sorted(by: { $0.1 - $0.0 < $1.1 - $1.0 }) {
            let have = gaps[(a + 1)...b].reduce(0, +)
            if width > have { for index in (a + 1)...b { gaps[index] += (width - have) / CGFloat(b - a) } }
        }
        var x: [CGFloat] = []
        for index in people.indices { x.append(index == 0 ? widths[0] / 2 : x[index - 1] + gaps[index]) }

        var scene = DiagramScene()
        var back = DiagramScene() // frames and boxes lie behind the lifelines
        let headHeight = max(36, people.map { $0.actor ? 40 + DiagramText.measure($0.label).height : DiagramText.measure($0.label).height + 16 }.max() ?? 36)
        let top: CGFloat = boxes.isEmpty ? 0 : 20
        var y = top + headHeight + 14
        var open: [(y: CGFloat, kind: String, label: String, low: Int, high: Int, dividers: [(CGFloat, String)])] = []
        var active = [[CGFloat]](repeating: [], count: people.count)
        var bars: [(Int, CGFloat, CGFloat, Int)] = []
        var spoken = ["Sequence diagram with " + people.map(\.label).joined(separator: ", ")]

        func touch(_ a: Int, _ b: Int) { for index in open.indices { open[index].low = min(open[index].low, a); open[index].high = max(open[index].high, b) } }
        for item in steps {
            switch item {
            case .message(let message):
                let size = DiagramText.measure(message.text, size: 11)
                let text = message.number.map { "\($0). " + message.text } ?? message.text
                let style = DiagramStyle(fill: .none, stroke: .line, dashed: message.dashed)
                touch(min(message.from, message.to), max(message.from, message.to))
                if message.from == message.to {
                    let at = x[message.from] + 5
                    y += 4
                    scene.line([CGPoint(x: at, y: y), CGPoint(x: at + 30, y: y), CGPoint(x: at + 30, y: y + max(18, size.height)), CGPoint(x: at, y: y + max(18, size.height))], head: message.head, style: style)
                    scene.text(text, CGPoint(x: at + 36, y: y + max(18, size.height) / 2), size: 11, anchor: .leading)
                    y += max(18, size.height) + 16
                } else {
                    y += size.height
                    let way: CGFloat = x[message.to] > x[message.from] ? 1 : -1
                    scene.text(text, CGPoint(x: (x[message.from] + x[message.to]) / 2, y: y - 3), size: 11, anchor: .bottom)
                    scene.line([CGPoint(x: x[message.from] + way * (active[message.from].isEmpty ? 0 : 5), y: y), CGPoint(x: x[message.to] - way * (active[message.to].isEmpty ? 0 : 5), y: y)],
                               head: message.head, tail: message.both ? .arrow : .none, style: style)
                    y += 16
                }
                spoken.append("\(people[message.from].label) to \(people[message.to].label): \(text)")
            case .note(let text, let from, let to, let side):
                let size = DiagramText.measure(text, size: 11)
                var frame = CGRect(x: 0, y: y, width: size.width + 18, height: size.height + 10)
                if side == 1 { frame.origin.x = x[from] + 10 }
                else if side == -1 { frame.origin.x = x[from] - 10 - frame.width }
                else { frame.size.width = max(frame.width, x[to] - x[from] + 50); frame.origin.x = (x[from] + x[to]) / 2 - frame.width / 2 }
                scene.box(.note, frame, DiagramStyle(fill: .note))
                scene.text(text, frame.center, size: 11)
                touch(from, to)
                y = frame.maxY + 12
                spoken.append("Note: \(text)")
            case .open(let kind, let label):
                open.append((y, kind, label, people.count, -1, []))
                y += kind == "rect" ? 8 : 26
                if !label.isEmpty { spoken.append("\(kind): \(label)") }
            case .divide(let label):
                if !open.isEmpty { open[open.count - 1].dividers.append((y, label)) }
                y += 22
                spoken.append("otherwise \(label)")
            case .close:
                guard let frame = open.popLast() else { continue }
                let low = frame.high < 0 ? 0 : frame.low, high = frame.high < 0 ? people.count - 1 : frame.high
                let inset = CGFloat(open.count) * 6
                let left = x[low] - widths[low] / 2 + inset - 8
                let width = max(x[high] + widths[high] / 2 - inset + 8 - left, DiagramText.measure(frame.label, size: 11).width + 80)
                let rect = CGRect(x: left, y: frame.y, width: width, height: y - frame.y)
                if frame.kind == "rect" { back.box(.rect, rect, DiagramStyle(fill: .group, stroke: .none)) }
                else {
                    back.box(.rect, rect, DiagramStyle(fill: .none, stroke: .line, dashed: true, width: 1))
                    scene.box(.note, CGRect(x: left, y: frame.y, width: DiagramText.measure(frame.kind, size: 11, weight: .semibold).width + 18, height: 18), DiagramStyle(fill: .paper))
                    scene.text(frame.kind, CGPoint(x: left + 7, y: frame.y + 9), size: 11, weight: .semibold, anchor: .leading)
                    if !frame.label.isEmpty { scene.text("[\(frame.label)]", CGPoint(x: left + DiagramText.measure(frame.kind, size: 11, weight: .semibold).width + 26, y: frame.y + 9), size: 11, paint: .faint, anchor: .leading) }
                    for (at, label) in frame.dividers {
                        back.line([CGPoint(x: left, y: at), CGPoint(x: left + width, y: at)], style: DiagramStyle(fill: .none, stroke: .line, dashed: true, width: 1))
                        if !label.isEmpty { scene.text("[\(label)]", CGPoint(x: left + 8, y: at + 10), size: 11, paint: .faint, anchor: .leading) }
                    }
                }
                y += 14
            case .activate(let who, let on):
                if on { active[who].append(y - 16) }
                else if let start = active[who].popLast() { bars.append((who, start, max(y - 16, start + 12), active[who].count)) }
            }
        }
        for who in people.indices { while let start = active[who].popLast() { bars.append((who, start, y, active[who].count)) } }
        let bottom = y + 6
        var out = DiagramScene()
        for (index, box) in boxes.enumerated() where !box.members.isEmpty {
            let left = x[box.members.first!] - widths[box.members.first!] / 2 - 8, right = x[box.members.last!] + widths[box.members.last!] / 2 + 8
            out.box(.rect, CGRect(x: left, y: 0, width: right - left, height: bottom + headHeight + 6), DiagramStyle(fill: .group, stroke: .none))
            if !box.label.isEmpty { out.text(box.label, CGPoint(x: (left + right) / 2, y: 10 + CGFloat(index % 2)), size: 11, weight: .semibold, paint: .faint) }
        }
        out.items += back.items
        for (index, person) in people.enumerated() {
            out.line([CGPoint(x: x[index], y: top + headHeight), CGPoint(x: x[index], y: bottom)], style: DiagramStyle(fill: .none, stroke: .line, dashed: true, width: 0.8))
            for edge in [top, bottom] {
                // Boxes stay their own size beside a taller stick figure, next to the lifeline.
                let height = DiagramText.measure(person.label).height + 16
                let frame = CGRect(x: x[index] - widths[index] / 2, y: edge == top ? top + headHeight - height : edge, width: widths[index], height: height)
                if person.actor {
                    out.box(.actor, CGRect(x: x[index] - 12, y: edge, width: 24, height: 36))
                    out.text(person.label, CGPoint(x: x[index], y: edge + 39), anchor: .top)
                } else {
                    out.box(.round, frame)
                    out.text(person.label, frame.center)
                }
            }
        }
        for (who, from, to, level) in bars.sorted(by: { $0.3 < $1.3 }) {
            out.box(.rect, CGRect(x: x[who] - 5 + CGFloat(level) * 5, y: from, width: 10, height: to - from), DiagramStyle(fill: .node))
        }
        out.items += scene.items
        if let title { out.text(title, CGPoint(x: ((x.first ?? 0) + (x.last ?? 0)) / 2, y: -10), size: 13, weight: .semibold, anchor: .bottom) }
        out.spoken = spoken.prefix(100).joined(separator: ". ")
        return out.fitted()
    }
}
