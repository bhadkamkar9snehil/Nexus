import SwiftUI

/// Text an agent or a person wrote, in Markdown: headings, lists, tables, code, links, pictures, files and diagrams.
struct RichText: View {
    let text: String
    @Environment(\.richTextHugs) private var hugs
    /// A very long text is read in parts: a single message many screens high is not drawn reliably by SwiftUI.
    private static let partWeight = 8_000
    @Local private var part = 0
    init(_ text: String) { self.text = text }

    var body: some View {
        let blocks = RichCache.blocks(text)
        let parts = Self.parts(blocks), shown = min(part, parts.count - 1)
        VStack(alignment: .leading, spacing: 8) {
            RichBlockStack(blocks: blocks[parts[shown]])
            if parts.count > 1 {
                HStack(spacing: 10) {
                    Button("Previous part") { part = shown - 1 }.disabled(shown == 0)
                    Text("Part \(shown + 1) of \(parts.count)").foregroundStyle(.secondary).monospacedDigit()
                    Button("Next part") { part = shown + 1 }.disabled(shown == parts.count - 1)
                }.font(.callout)
            }
        }
        .frame(maxWidth: hugs ? nil : .infinity, alignment: .leading)
    }
    /// At least one part, and each with at least one block.
    private static func parts(_ blocks: [RichBlock]) -> [Range<Int>] {
        var parts: [Range<Int>] = [], start = 0, used = 0
        for (index, block) in blocks.enumerated() {
            if index > start, used + block.weight > partWeight { parts.append(start..<index); start = index; used = 0 }
            used += block.weight
        }
        return parts + [start..<blocks.count]
    }
}

private struct RichHugsKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// A message bubble is only as wide as its words; everywhere else a text fills its line.
    var richTextHugs: Bool { get { self[RichHugsKey.self] } set { self[RichHugsKey.self] = newValue } }
}

/// Each text is read once and then kept while the app has room for it.
@MainActor enum RichCache {
    private final class Entry { let blocks: [RichBlock]; init(_ blocks: [RichBlock]) { self.blocks = blocks } }
    private static let cache: NSCache<NSString, Entry> = { let cache = NSCache<NSString, Entry>(); cache.countLimit = 600; return cache }()
    static func blocks(_ text: String) -> [RichBlock] {
        if let known = cache.object(forKey: text as NSString) { return known.blocks }
        let blocks = MarkupParser.parse(text)
        cache.setObject(Entry(blocks), forKey: text as NSString)
        return blocks
    }
}

struct RichBlockStack: View {
    let blocks: ArraySlice<RichBlock>
    var body: some View {
        ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in RichBlockView(block: block) }
    }
}

private struct RichBlockView: View {
    let block: RichBlock
    var body: some View {
        switch block {
        case .paragraph(let text): words(text)
        case .heading(let level, let text): words(text).font(level <= 2 ? .title3.weight(.semibold) : .headline).accessibilityAddTraits(.isHeader).padding(.top, 2)
        case .rule: Divider()
        case .code(let language, let text): RichCodeBlock(language: language, code: text)
        case .quote(let callout, let blocks): RichQuote(callout: callout, blocks: blocks)
        case .list(let items): RichList(items: items)
        case .table(let table): RichTableView(table: table)
        case .image(let alt, let url): RichImage(alt: alt, url: url)
        case .media(let label, let url): RichMedia(label: label, url: url)
        case .svg(let xml): RichSVG(xml: xml)
        case .drawio(let xml): RichDrawio(xml: xml)
        case .mermaid(let source): MermaidBlock(source: source)
        }
    }
    private func words(_ text: AttributedString) -> some View {
        Text(text).textSelection(.enabled).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
    }
}

private struct RichQuote: View {
    let callout: String?, blocks: [RichBlock]
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let callout {
                Text(callout.capitalized).font(.callout.weight(.semibold))
                    .foregroundStyle(callout == "caution" ? Color.dangerText : callout == "important" || callout == "warning" ? Color.warningText : Color.primary)
            }
            RichBlockStack(blocks: blocks[...])
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Color.group, in: .rect(cornerRadius: 8))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(callout?.capitalized ?? "Quote")
    }
}

private struct RichList: View {
    let items: [RichListItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if let checked = item.checked {
                        Image(systemName: checked ? "checkmark.square.fill" : "square").foregroundStyle(.secondary)
                            .accessibilityLabel(checked ? "Completed task" : "Incomplete task")
                    } else {
                        Text(item.marker).foregroundStyle(.secondary).monospacedDigit().frame(minWidth: 10, alignment: .trailing)
                    }
                    VStack(alignment: .leading, spacing: 4) { RichBlockStack(blocks: item.blocks[...]) }
                }
            }
        }
        .padding(.leading, 4)
    }
}

private struct RichTableView: View {
    let table: RichTable
    @Local private var all = false
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow { ForEach(table.header.indices, id: \.self) { cell(table.header[$0], $0).fontWeight(.semibold) } }
                        .background(Color.group)
                    ForEach(Array(table.rows.prefix(all ? 1000 : RichTable.shown).enumerated()), id: \.offset) { _, row in
                        Divider()
                        GridRow { ForEach(row.indices, id: \.self) { cell(row[$0], $0) } }
                    }
                }
                .fixedSize()
                .overlay(Rectangle().stroke(Color.primary.opacity(0.12)))
                .padding(.bottom, 1)
            }
            .accessibilityLabel("Message table")
            if table.rows.count > RichTable.shown {
                Button(all ? "Show first \(RichTable.shown) rows" : "Show all \(table.rows.count) rows") { all.toggle() }.buttonStyle(.link)
                if all, table.rows.count > 1000 { Text("Only the first 1000 rows are shown; Copy has everything.").font(.caption).foregroundStyle(.secondary) }
            }
        }
    }
    private func cell(_ text: AttributedString, _ column: Int) -> some View {
        let align = column < table.aligns.count ? table.aligns[column] : .leading
        let alignment: Alignment = align == .center ? .center : align == .trailing ? .trailing : .leading
        let long = text.characters.count > 48
        // A long cell wraps at a fixed width; inside a sideways scroll view nothing else would make it wrap.
        return Text(text).textSelection(.enabled).multilineTextAlignment(align == .center ? .center : align == .trailing ? .trailing : .leading)
            .fixedSize(horizontal: !long, vertical: true).frame(width: long ? 300 : nil, alignment: alignment)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: alignment)
            .gridColumnAlignment(align == .center ? .center : align == .trailing ? .trailing : .leading)
    }
}
