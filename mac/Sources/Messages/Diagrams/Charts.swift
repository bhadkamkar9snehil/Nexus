// `pie` and `gantt`.
import SwiftUI

enum PieDrawing {
    static func scene(_ source: MermaidSource) throws -> DiagramScene {
        var words = source.head.dropFirst(3).trimmingCharacters(in: .whitespaces)
        var showData = false, title = source.title ?? ""
        if words.hasPrefix("showData") { showData = true; words = words.dropFirst(8).trimmingCharacters(in: .whitespaces) }
        if words.hasPrefix("title ") { title = String(words.dropFirst(6)) } else if !words.isEmpty { throw DiagramProblem.line(source.head) }
        var slices: [(String, Double)] = []
        for line in source.statements {
            if line.hasPrefix("title ") { title = String(line.dropFirst(6)) }
            else if line == "showData" { showData = true }
            else if let match = line.wholeMatch(of: /"([^"]*)"\s*:\s*([0-9]+(?:\.[0-9]+)?)/), let value = Double(match.2) { slices.append((MermaidSource.label(String(match.1)), value)) }
            else if !line.hasPrefix("accTitle") && !line.hasPrefix("accDescr") { throw DiagramProblem.line(line) }
            guard slices.count <= 40 else { throw DiagramProblem.tooLarge }
        }
        let total = slices.reduce(0) { $0 + $1.1 }
        guard total > 0, total.isFinite else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has no values.") }
        var scene = DiagramScene()
        let radius: CGFloat = 110, center = CGPoint(x: radius, y: radius)
        var angle = -90.0
        for (index, slice) in slices.enumerated() {
            let part = slice.1 / total, next = angle + part * 360
            scene.items.append(.wedge(center: center, radius: radius, from: angle, to: next, paint: .series(index)))
            if part >= 0.06 {
                let middle = (angle + next) / 2 * .pi / 180
                scene.text("\(Int((part * 100).rounded()))%", CGPoint(x: center.x + cos(middle) * radius * 0.66, y: center.y + sin(middle) * radius * 0.66), weight: .semibold, paint: .hex(0xFFFFFF))
            }
            angle = next
        }
        var y = max(4, radius - CGFloat(slices.count) * 10)
        for (index, slice) in slices.enumerated() {
            scene.box(.rect, CGRect(x: radius * 2 + 22, y: y, width: 12, height: 12), DiagramStyle(fill: .series(index), stroke: .none))
            let label = slice.0 + (showData ? "  [\(slice.1.formatted())]" : "")
            scene.text(label, CGPoint(x: radius * 2 + 40, y: y + 6), anchor: .leading)
            y += max(20, DiagramText.measure(label).height + 4)
        }
        if !title.isEmpty { scene.text(title, CGPoint(x: radius, y: -12), size: 13, weight: .semibold, anchor: .bottom) }
        scene.spoken = "Pie chart \(title). " + slices.map { "\($0.0): \($0.1.formatted()), \(Int(($0.1 / total * 100).rounded())) percent" }.joined(separator: ". ")
        return scene.fitted()
    }
}

struct GanttDrawing {
    private struct GanttTask { var name: String, id: String? = nil, start: Date, end: Date, done = false, active = false, critical = false, milestone = false, section: String }
    private var format = "yyyy-MM-dd"
    private var axis: String?
    private var title = ""
    private var section = ""
    private var tasks: [GanttTask] = []
    private var weekends = false
    private var holidays: Set<String> = []
    private var freeDays: Set<Int> = []
    private var calendar: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()

    static func scene(_ source: MermaidSource) throws -> DiagramScene {
        var chart = GanttDrawing()
        chart.title = source.title ?? ""
        for line in source.statements {
            try chart.read(line)
            guard chart.tasks.count <= 150 else { throw DiagramProblem.tooLarge }
        }
        guard !chart.tasks.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has no tasks.") }
        return try chart.draw()
    }

    private mutating func read(_ line: String) throws {
        let word = String(line.prefix { !$0.isWhitespace })
        let rest = line.dropFirst(word.count).trimmingCharacters(in: .whitespaces)
        switch word {
        case "title": title = rest
        case "section": section = MermaidSource.label(rest)
        case "dateFormat": format = try Self.pattern(rest)
        case "axisFormat": axis = rest
        case "todayMarker", "tickInterval", "accTitle:", "accDescr:", "inclusiveEndDates", "topAxis": if word == "inclusiveEndDates" { throw DiagramProblem.line(line) }
        case "excludes":
            for item in rest.lowercased().split(whereSeparator: { $0 == "," || $0 == " " }) {
                let days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
                if item == "weekends" { weekends = true }
                else if let day = days.firstIndex(of: String(item)) { freeDays.insert(day + 1) }
                else if date(String(item)) != nil { holidays.insert(day(date(String(item))!)) }
                else { throw DiagramProblem.line(line) }
            }
            guard freeDays.count + (weekends ? 2 : 0) < 7 else { throw DiagramProblem.line(line) }
        default: try task(line)
        }
    }

    /// Mermaid writes dates as `YYYY-MM-DD`; the Mac as `yyyy-MM-dd`.
    private static func pattern(_ text: String) throws -> String {
        if text == "X" || text == "x" { return text }
        var out = text.replacingOccurrences(of: "YYYY", with: "yyyy").replacingOccurrences(of: "YY", with: "yy").replacingOccurrences(of: "DD", with: "dd")
        out = out.replacingOccurrences(of: "D", with: "d")
        guard out.allSatisfy({ !$0.isLetter || "yMdHhmsSaT".contains($0) }) else { throw DiagramProblem("This Mermaid diagram could not be rendered: its date format is not understood.") }
        return out.replacingOccurrences(of: "T", with: "'T'")
    }
    private func date(_ text: String) -> Date? {
        if format == "X" { return Double(text).map { Date(timeIntervalSince1970: $0) } }
        if format == "x" { return Double(text).map { Date(timeIntervalSince1970: $0 / 1000) } }
        let reader = DateFormatter()
        reader.locale = Locale(identifier: "en_US_POSIX"); reader.timeZone = calendar.timeZone; reader.dateFormat = format; reader.isLenient = false
        guard let date = reader.date(from: text), (1900...2200).contains(calendar.component(.year, from: date)) || !format.contains("y") else { return nil }
        return date
    }
    private func day(_ date: Date) -> String { "\(calendar.ordinality(of: .day, in: .era, for: date) ?? 0)" }
    private func isFree(_ date: Date) -> Bool {
        let weekday = calendar.component(.weekday, from: date)
        return (weekends && (weekday == 1 || weekday == 7)) || freeDays.contains(weekday) || holidays.contains(day(date))
    }
    /// `3d` after a start: days that are excluded do not count.
    private func end(of text: String, after start: Date) -> Date? {
        guard let match = text.wholeMatch(of: /(\d+(?:\.\d+)?)(ms|[smhdwMy])/), let value = Double(match.1), value <= 100_000 else { return nil }
        let seconds: Double
        switch match.2 {
        case "ms": seconds = value / 1000
        case "s": seconds = value
        case "m": seconds = value * 60
        case "h": seconds = value * 3600
        case "d": seconds = value * 86_400
        case "w": seconds = value * 604_800
        case "M": return calendar.date(byAdding: .month, value: Int(value), to: start)
        default: return calendar.date(byAdding: .year, value: Int(value), to: start)
        }
        var end = start.addingTimeInterval(seconds)
        if (weekends || !freeDays.isEmpty || !holidays.isEmpty), seconds >= 86_400, seconds < 86_400 * 3000 {
            var at = start.addingTimeInterval(86_400), passed = 0
            while at <= end, passed < 6000 { if isFree(at) { end.addTimeInterval(86_400) }; at.addTimeInterval(86_400); passed += 1 }
        }
        return end
    }

    private mutating func task(_ line: String) throws {
        guard let colon = line.lastIndex(of: ":") ?? nil, colon > line.startIndex else { throw DiagramProblem.line(line) }
        // A time such as 12:30 also holds a colon, so the name ends at the first one that a tag, name or date follows.
        let split = format.contains(":") ? line.firstIndex(of: ":")! : colon
        var parts = line[line.index(after: split)...].split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        var task = GanttTask(name: MermaidSource.label(String(line[..<split])), start: .now, end: .now, section: section)
        while let first = parts.first {
            if first == "done" { task.done = true } else if first == "active" { task.active = true }
            else if first == "crit" { task.critical = true } else if first == "milestone" { task.milestone = true }
            else { break }
            parts.removeFirst()
        }
        guard (1...3).contains(parts.count) else { throw DiagramProblem.line(line) }
        if parts.count == 3 { task.id = parts.removeFirst() }
        if parts.count == 2 {
            if parts[0].hasPrefix("after ") {
                let ids = parts[0].dropFirst(6).split(separator: " ").map(String.init)
                let ends = ids.compactMap { id in tasks.first { $0.id == id }?.end }
                guard ends.count == ids.count, let latest = ends.max() else { throw DiagramProblem.line(line) }
                task.start = latest
            } else if let start = date(parts[0]) { task.start = start }
            else { throw DiagramProblem.line(line) }
            parts.removeFirst()
        } else if let last = tasks.last { task.start = last.end }
        else { throw DiagramProblem.line(line) }
        if parts[0].hasPrefix("until "), let other = tasks.first(where: { $0.id == String(parts[0].dropFirst(6)) }) { task.end = other.start }
        else if let end = end(of: parts[0], after: task.start) { task.end = end }
        else if let end = date(parts[0]) { task.end = end }
        else { throw DiagramProblem.line(line) }
        guard task.end >= task.start else { throw DiagramProblem.line(line) }
        tasks.append(task)
    }

    private func draw() throws -> DiagramScene {
        let first = tasks.map(\.start).min()!, last = tasks.map(\.end).max()!
        let span = max(last.timeIntervalSince(first), 1)
        let labels = min(260, max(90, tasks.map { DiagramText.measure($0.name).width }.max()! + 12))
        let sections = tasks.reduce(into: [String]()) { if $0.last != $1.section { $0.append($1.section) } }
        let margin = sections.allSatisfy(\.isEmpty) ? 0 : min(150, sections.map { DiagramText.measure($0, weight: .semibold).width }.max()! + 14)
        let left = margin + labels, width: CGFloat = 520, row: CGFloat = 24
        func x(_ date: Date) -> CGFloat { left + CGFloat(date.timeIntervalSince(first) / span) * width }
        var scene = DiagramScene()
        let height = CGFloat(tasks.count) * row
        let writer = DateFormatter()
        writer.locale = Locale(identifier: "en_US_POSIX"); writer.timeZone = calendar.timeZone; writer.dateFormat = dateAxis(span)
        for tick in 0...6 {
            let date = first.addingTimeInterval(span * Double(tick) / 6), at = x(date)
            scene.line([CGPoint(x: at, y: 0), CGPoint(x: at, y: height)], style: DiagramStyle(fill: .none, stroke: .line, dashed: true, width: 0.5))
            scene.text(writer.string(from: date), CGPoint(x: at, y: height + 4), size: 10, paint: .faint, anchor: .top)
        }
        var section: String?
        var shade = -1
        for (index, task) in tasks.enumerated() {
            let y = CGFloat(index) * row
            if task.section != section {
                section = task.section; shade += 1
                if index > 0 { scene.line([CGPoint(x: 0, y: y), CGPoint(x: left + width, y: y)], style: DiagramStyle(fill: .none, stroke: .line, width: 0.5)) }
                if !task.section.isEmpty { scene.text(task.section, CGPoint(x: 0, y: y + row / 2), weight: .semibold, paint: .faint, anchor: .leading) }
            }
            scene.text(task.name.replacingOccurrences(of: "\n", with: " "), CGPoint(x: margin, y: y + row / 2), anchor: .leading)
            var style = DiagramStyle(fill: task.done ? .group : task.active ? .accent : .series(shade), stroke: task.critical ? .series(4) : task.done ? .line : .none)
            style.width = task.critical ? 2 : 1
            if task.milestone {
                let at = x(task.start.addingTimeInterval(task.end.timeIntervalSince(task.start) / 2))
                scene.box(.diamond, CGRect(x: at - 8, y: y + 4, width: 16, height: 16), style)
            } else {
                scene.box(.round, CGRect(x: x(task.start), y: y + 5, width: max(3, x(task.end) - x(task.start)), height: row - 10), style)
            }
        }
        if !title.isEmpty { scene.text(title, CGPoint(x: left + width / 2, y: -8), size: 13, weight: .semibold, anchor: .bottom) }
        let spoken = tasks.map { "\($0.name), \($0.done ? "done, " : $0.active ? "active, " : "")\($0.critical ? "critical, " : "")\($0.start.formatted(date: .abbreviated, time: .omitted)) to \($0.end.formatted(date: .abbreviated, time: .omitted))" }
        scene.spoken = "Gantt chart \(title). " + spoken.joined(separator: ". ")
        return scene.fitted()
    }
    /// The axis format of the diagram (`%d %b`), or one that suits how long it is.
    private func dateAxis(_ span: Double) -> String {
        if let axis {
            let codes: [Character: String] = ["Y": "yyyy", "y": "yy", "m": "MM", "d": "dd", "e": "d", "b": "MMM", "B": "MMMM", "a": "EEE", "A": "EEEE", "H": "HH", "M": "mm", "S": "ss", "j": "DDD", "U": "ww", "W": "ww"]
            var out = "", code = false
            for character in axis {
                if code { out += codes[character] ?? ""; code = false }
                else if character == "%" { code = true }
                else if character.isLetter { out += "'\(character)'" }
                else { out.append(character) }
            }
            if !out.isEmpty { return out }
        }
        return span < 3 * 86_400 ? "HH:mm" : span < 200 * 86_400 ? "d MMM" : "MMM yyyy"
    }
}
