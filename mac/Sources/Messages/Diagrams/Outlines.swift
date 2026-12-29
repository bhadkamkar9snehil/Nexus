// `mindmap` and `timeline`.
import SwiftUI

enum MindmapDrawing {
    private struct Topic { var text: String, shape: DiagramShape, indent: Int, children: [Int] = [], depth = 0, branch = 0 }

    static func scene(_ source: MermaidSource) throws -> DiagramScene {
        var topics: [Topic] = [], path: [Int] = []
        let forms: [(String, String, DiagramShape)] = [("((", "))", .circle), ("))", "((", .bang), ("{{", "}}", .hexagon), ("(", ")", .round), (")", "(", .cloud), ("[", "]", .rect)]
        for line in source.lines {
            var text = line.trimmingCharacters(in: .whitespaces)
            if text.isEmpty || text.hasPrefix("::icon") || text.hasPrefix(":::") { continue }
            if let mark = text.range(of: ":::") { text = String(text[..<mark.lowerBound]) }
            let indent = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
            var shape = DiagramShape.plain
            // An optional name, then the shape around the words.
            let name = text.prefix { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
            let after = text.dropFirst(name.count)
            if let form = forms.first(where: { after.hasPrefix($0.0) && after.hasSuffix($0.1) && after.count >= $0.0.count + $0.1.count }) {
                text = String(after.dropFirst(form.0.count).dropLast(form.1.count))
                shape = form.2
            }
            while let last = path.last, topics[last].indent >= indent { path.removeLast() }
            if !topics.isEmpty && path.isEmpty { throw DiagramProblem.line(line) }
            let index = topics.count
            var topic = Topic(text: MermaidSource.label(text, width: 26), shape: shape, indent: indent, depth: path.count)
            if let parent = path.last {
                topic.branch = path.count == 1 ? topics[parent].children.count : topics[parent].branch
                topics[parent].children.append(index)
            }
            topics.append(topic)
            path.append(index)
            guard topics.count <= 200, path.count <= 12 else { throw DiagramProblem.tooLarge }
        }
        guard !topics.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has nothing to show.") }

        let sizes = topics.map { topic -> CGSize in
            let text = DiagramText.measure(topic.text)
            if topic.shape == .circle { let side = max(text.width, text.height) + 24; return CGSize(width: side, height: side) }
            let extra: CGFloat = topic.shape == .cloud || topic.shape == .bang ? 22 : 0
            return CGSize(width: text.width + 22 + extra, height: text.height + 12 + extra)
        }
        var columns = [CGFloat](repeating: 0, count: (topics.map(\.depth).max() ?? 0) + 1)
        for (index, topic) in topics.enumerated() { columns[topic.depth] = max(columns[topic.depth], sizes[index].width) }
        var frames = [CGRect](repeating: .zero, count: topics.count)
        var next: CGFloat = 0
        // Leaves go below one another; a topic sits beside the middle of what hangs from it.
        func place(_ index: Int) {
            let topic = topics[index]
            let x = columns.prefix(topic.depth).reduce(0) { $0 + $1 + 40 }
            var middle: CGFloat
            if topic.children.isEmpty { middle = next + sizes[index].height / 2; next += sizes[index].height + 8 }
            else {
                let before = next
                topic.children.forEach(place)
                middle = (frames[topic.children.first!].midY + frames[topic.children.last!].midY) / 2
                if sizes[index].height > next - before { next = before + sizes[index].height + 8 }
            }
            frames[index] = CGRect(x: x, y: middle - sizes[index].height / 2, width: sizes[index].width, height: sizes[index].height)
        }
        place(0)
        var scene = DiagramScene()
        for (index, topic) in topics.enumerated() {
            for child in topic.children {
                let a = CGPoint(x: frames[index].maxX, y: frames[index].midY), b = CGPoint(x: frames[child].minX, y: frames[child].midY)
                scene.line([a, CGPoint(x: a.x + 20, y: a.y), CGPoint(x: b.x - 20, y: b.y), b], style: DiagramStyle(fill: .none, stroke: .series(topics[child].branch), width: 1.6), smooth: true)
            }
        }
        for (index, topic) in topics.enumerated() {
            let frame = frames[index], color: DiagramPaint = index == 0 ? .accent : .series(topic.branch)
            if topic.shape == .plain { scene.line([CGPoint(x: frame.minX, y: frame.maxY), CGPoint(x: frame.maxX, y: frame.maxY)], style: DiagramStyle(fill: .none, stroke: color, width: 1.6)) }
            else { scene.box(topic.shape, frame, DiagramStyle(stroke: color, width: 1.6)) }
            scene.text(topic.text, frame.center, weight: index == 0 ? .semibold : .regular)
        }
        var spoken: [String] = []
        for topic in topics { for child in topic.children { spoken.append("\(topics[child].text) under \(topic.text)") } }
        scene.spoken = "Mind map of \(topics[0].text). " + spoken.prefix(100).joined(separator: ". ")
        return scene.fitted()
    }
}

enum TimelineDrawing {
    private struct Period { var name: String, events: [String], section: Int }

    static func scene(_ source: MermaidSource) throws -> DiagramScene {
        var title = source.title ?? "", sections: [String] = [], periods: [Period] = []
        for line in source.statements {
            if line.hasPrefix("title ") { title = String(line.dropFirst(6)) }
            else if line.hasPrefix("section ") { sections.append(MermaidSource.label(String(line.dropFirst(8)), width: 24)) }
            else if line.hasPrefix("accTitle") || line.hasPrefix("accDescr") {}
            else if line.hasPrefix(":") {
                guard !periods.isEmpty else { throw DiagramProblem.line(line) }
                periods[periods.count - 1].events += events(line.dropFirst())
            } else {
                let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
                periods.append(Period(name: MermaidSource.label(String(parts[0]), width: 20), events: parts.count > 1 ? events(parts[1]) : [], section: sections.count - 1))
            }
            guard periods.count <= 60, periods.reduce(0, { $0 + $1.events.count }) <= 200 else { throw DiagramProblem.tooLarge }
        }
        guard !periods.isEmpty else { throw DiagramProblem("This Mermaid diagram could not be rendered: it has nothing to show.") }
        let widths = periods.map { period in max(90, ([period.name] + period.events).map { DiagramText.measure($0, size: 11).width }.max()! + 24) }
        let names = periods.map { DiagramText.measure($0.name).height + 12 }.max()!
        let top: CGFloat = sections.isEmpty ? 0 : 36
        var scene = DiagramScene(), x: CGFloat = 0
        var lefts: [CGFloat] = []
        for width in widths { lefts.append(x); x += width + 10 }
        for (index, section) in sections.enumerated() {
            let own = periods.indices.filter { periods[$0].section == index }
            guard let first = own.first, let last = own.last else { continue }
            let frame = CGRect(x: lefts[first], y: 0, width: max(lefts[last] + widths[last] - lefts[first], DiagramText.measure(section).width + 12), height: 28)
            scene.box(.round, frame, DiagramStyle(fill: .group, stroke: .series(index)))
            scene.text(section, frame.center, weight: .semibold)
        }
        let axis = top + names + 10
        scene.line([CGPoint(x: 0, y: axis), CGPoint(x: x, y: axis)], head: .arrow, style: DiagramStyle(fill: .none, stroke: .line, width: 1.5))
        for (index, period) in periods.enumerated() {
            let color: DiagramPaint = .series(period.section < 0 ? index : period.section)
            let head = CGRect(x: lefts[index], y: top, width: widths[index], height: names)
            scene.box(.round, head, DiagramStyle(stroke: color, width: 1.6))
            scene.text(period.name, head.center, weight: .semibold)
            scene.box(.circle, CGRect(x: head.midX - 4, y: axis - 4, width: 8, height: 8), DiagramStyle(fill: color, stroke: color))
            var y = axis + 14
            for event in period.events {
                let height = DiagramText.measure(event, size: 11).height + 10
                let frame = CGRect(x: lefts[index], y: y, width: widths[index], height: height)
                scene.box(.round, frame, DiagramStyle(fill: .group, stroke: .none))
                scene.text(event, frame.center, size: 11)
                y += height + 6
            }
        }
        if !title.isEmpty { scene.text(title, CGPoint(x: x / 2, y: -8), size: 13, weight: .semibold, anchor: .bottom) }
        scene.spoken = "Timeline \(title). " + periods.map { "\($0.name): \($0.events.joined(separator: ", "))" }.joined(separator: ". ")
        return scene.fitted()
    }
    private static func events(_ text: Substring) -> [String] {
        text.components(separatedBy: " : ").map { MermaidSource.label($0, width: 22) }.filter { !$0.isEmpty }
    }
}
