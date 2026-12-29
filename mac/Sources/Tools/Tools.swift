// The tools Nexus offers to agents, with what each takes. Native form of monitor-ui/views.tsx.
import SwiftUI

private struct ToolInfo: Decodable, Identifiable, Sendable {
    struct Schema: Decodable, Sendable { var properties: [String: JSON]?, required: [String]? }
    var name: String, description: String?, inputSchema: Schema?
    var id: String { name }
    /// Required inputs first, in the order the service lists them.
    var inputs: [(key: String, value: JSON, required: Bool)] {
        let all = inputSchema?.properties ?? [:], needed = inputSchema?.required ?? []
        return needed.compactMap { key in all[key].map { (key, $0, true) } } + all.keys.filter { !needed.contains($0) }.sorted().map { ($0, all[$0] ?? .null, false) }
    }
}
private struct ToolList: Decodable, Sendable { var tools: [ToolInfo]? }
struct ToolMark: Identifiable { let id: String, name: String, group: String, calls: Int }
private struct ToolRow: Identifiable {
    let tool: ToolInfo, calls: Int
    var id: String { tool.name }
    var name: String { Words.tool(tool.name) }
    var group: String { Words.group(tool.name) }
}
let toolKinds = ["Browser", "Desktop", "Terminal", "Search", "Network", "Agents", "Decisions", "Visual", "Nexus"]
private func valueName(_ input: JSON) -> String {
    if !input["enum"].array.isEmpty { return input["enum"].array.map { $0.string ?? $0.number.map { Words.number($0) } ?? "" }.joined(separator: ", ") }
    return ["string": "Text", "integer": "Whole number", "number": "Number", "object": "Named values", "array": "List", "boolean": "Yes or no"][input["type"].string ?? ""] ?? "Value"
}

struct ToolsPage: View {
    private let feed = Feed<ToolList>.at("/tools", every: .seconds(600))
    private let runs = Feeds.runs, runtime = Feeds.runtime
    @Local private var query = ""
    @Local private var kind = ""
    @Local private var selected = ""
    @Local private var counts: [String: Int] = [:]
    @Local private var order: [KeyPathComparator<ToolRow>] = []
    @AppStorage("showing.tools") private var showing = Showing.picture

    var body: some View {
        let tools = feed.value?.tools
        let search = query.lowercased()
        var rows = (tools ?? []).map { ToolRow(tool: $0, calls: counts[$0.name] ?? 0) }.filter { row in
            (kind.isEmpty || row.group == kind) && (search.isEmpty || "\(row.tool.name) \(row.tool.description ?? "") \(row.name)".lowercased().contains(search))
        }
        rows.sort(using: order)
        let chosen = tools?.first { $0.name == selected }
        let agents = (runtime.value?.agents ?? []).filter { $0.registered == true }.map(\.name)
        return ListDetail(detailWidth: 400, showsDetail: chosen != nil) {
            VStack(spacing: 0) {
                HStack {
                    if let tools { Text(Words.many(tools.count, "tool")).font(.callout).foregroundStyle(.secondary) }
                    Spacer()
                    Picker("Kind", selection: $kind) { Text("All kinds").tag(""); ForEach(toolKinds, id: \.self) { Text($0).tag($0) } }.labelsHidden().fixedSize().help("Kind")
                }.padding(.horizontal, 16).padding(.vertical, 10)
                Divider()
                if tools == nil, feed.error == nil {
                    Skeleton(label: "Loading tools…")
                } else if rows.isEmpty {
                    Empty(tools == nil ? "The list of tools is not available right now." : tools?.isEmpty == true ? "No tools yet. The tools your agents can call appear here once Nexus lists them." : "No matching tools.", symbol: "wrench.and.screwdriver").frame(maxHeight: .infinity)
                } else if showing == .picture {
                    ToolPicture(tools: rows.map { ToolMark(id: $0.id, name: $0.name, group: $0.group, calls: $0.calls) }, selected: selected) { selected = $0 }
                } else {
                    Table(rows, selection: Binding(get: { selected.isEmpty ? nil : selected }, set: { selected = $0 ?? "" }), sortOrder: $order) {
                        TableColumn("Tool", value: \.name) { Text($0.name).lineLimit(1).help($0.tool.name) }.width(min: 160, ideal: 240)
                        TableColumn("Kind", value: \.group) { Text($0.group) }.width(min: 70, ideal: 120)
                        TableColumn("Calls", value: \.calls) { Text(Words.number(Double($0.calls))).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }.width(min: 50, ideal: 70)
                    }.alternatingRowBackgrounds(.disabled)
                }
                if !agents.isEmpty {
                    Divider()
                    Text("Used by " + agents.joined(separator: " and ")).font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 6).lineLimit(1)
                }
            }
        } detail: {
            if let chosen { details(chosen) }
        }
        .searchable(text: $query, prompt: tools.map { "Search \($0.count) tools" } ?? "Search tools")
        .toolbar { ToolbarItem(placement: .primaryAction) { ShowingPicker(showing: $showing) } }
        .following(feed).following(runs).following(runtime)
        .onChange(of: runs.value?.count ?? 0, initial: true) { counts = (runs.value ?? []).reduce(into: [:]) { $0[$1.tool, default: 0] += 1 } }
    }

    private func details(_ tool: ToolInfo) -> some View {
        let times = (runs.value ?? []).filter { $0.tool == tool.name }.compactMap(\.ms).sorted()
        let calls = counts[tool.name] ?? 0
        let usual: Double? = times.isEmpty ? nil : (times[(times.count - 1) / 2] + times[times.count / 2]) / 2
        let meta = [tool.name, calls > 0 ? Words.many(calls, "call") : nil, usual.map { "usually " + Words.duration($0) }].compactMap { $0 }.joined(separator: " · ")
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DetailHead(title: Words.tool(tool.name), close: { selected = "" }) { Text(meta).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
                Text(tool.description ?? "").textSelection(.enabled)
                if !tool.inputs.isEmpty {
                    VStack(spacing: 0) {
                        HStack { Text("Input"); Spacer(); Text("Value") }.font(.callout.weight(.semibold)).padding(.bottom, 4)
                        Divider()
                        ForEach(tool.inputs, id: \.key) { input in
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text("\(Text(input.key).font(.callout.monospaced()))\(Text(input.required ? "" : " optional").foregroundStyle(.secondary))")
                                Spacer(minLength: 8)
                                Text(valueName(input.value)).multilineTextAlignment(.trailing).foregroundStyle(.secondary)
                            }.font(.callout).padding(.vertical, 5).textSelection(.enabled).accessibilityElement(children: .combine)
                            Divider()
                        }
                    }
                }
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }.accessibilityLabel("Tool details")
    }
}
