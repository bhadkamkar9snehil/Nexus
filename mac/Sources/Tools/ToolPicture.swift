// The tools by kind, each with how often it was called.
import SwiftUI

struct ToolPicture: View {
    let tools: [ToolMark], selected: String, select: (String) -> Void

    var body: some View {
        let most = tools.map(\.calls).max() ?? 0
        let groups = Dictionary(grouping: tools, by: \.group).sorted { ($1.value.reduce(0) { $0 + $1.calls }, $0.key) < ($0.value.reduce(0) { $0 + $1.calls }, $1.key) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                PictureTitle(finding(most), note: most > 0 ? "Bars count the recorded calls." : nil)
                ForEach(groups, id: \.key) { group, own in
                    Text(group).font(.headline).padding(.top, 12).accessibilityAddTraits(.isHeader)
                    ForEach(own.sorted { ($1.calls, $0.name) < ($0.calls, $1.name) }) { row($0, most) }
                }
            }.padding(16)
        }.accessibilityLabel("Tools by kind")
    }
    private func row(_ tool: ToolMark, _ most: Int) -> some View {
        Button { select(tool.id) } label: {
            HStack(spacing: 12) {
                Text(tool.name).lineLimit(1).frame(maxWidth: 240, alignment: .leading)
                CapacityBar(fraction: most > 0 ? Double(tool.calls) / Double(most) : 0)
                Text(Words.number(Double(tool.calls))).font(.callout).monospacedDigit().foregroundStyle(.secondary).frame(width: 60, alignment: .trailing)
            }
            .padding(.horizontal, 8).padding(.vertical, 4).background(selected == tool.id ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 6)).contentShape(.rect)
        }
        .buttonStyle(.plain).help("\(tool.id): \(Words.many(tool.calls, "call"))")
        .accessibilityLabel("\(tool.name), \(Words.many(tool.calls, "call"))").accessibilityAddTraits(selected == tool.id ? .isSelected : [])
    }
    private func finding(_ most: Int) -> String {
        guard most > 0 else { return "No calls recorded for these tools yet" }
        let top = tools.filter { $0.calls == most }
        return top.count == 1 ? "\(top[0].name) is used most: \(Words.many(most, "call"))" : "\(top.count) tools are used most: \(Words.many(most, "call")) each"
    }
}
