import SwiftUI

private struct ToolUse: Identifiable {
    let tool: String, rows: [Run], name: String, calls: Int, input: Double, output: Double, cost: Double, reports: Int
    var id: String { tool }
    init(_ tool: String, _ rows: [Run]) {
        self.tool = tool; self.rows = rows; name = Words.tool(tool); calls = rows.count
        input = rows.reduce(0) { $0 + ($1.inputTokens ?? 0) }
        output = rows.reduce(0) { $0 + ($1.outputTokens ?? 0) }
        cost = rows.reduce(0) { $0 + ($1.estimatedJevUsd ?? 0) }
        reports = rows.filter(reportsUse).count
    }
}
private func reportsUse(_ run: Run) -> Bool { [run.inputTokens, run.outputTokens, run.estimatedJevUsd].contains { ($0 ?? 0) != 0 } }
private func orDash(_ value: Double, _ write: (Double) -> String) -> String { value != 0 ? write(value) : "—" }

/// What the calls of the period cost, tool by tool.
struct UsagePage: View {
    let showing: Showing, runs: [Run], loading: Bool, failure: String?
    @Environment(Router.self) private var router
    @Local private var selected: String?
    @Local private var slot: Milliseconds?
    @Local private var all = false
    @Local private var order = [KeyPathComparator(\ToolUse.cost, order: .reverse), KeyPathComparator(\ToolUse.calls, order: .reverse)]

    var body: some View {
        let tools = Dictionary(grouping: runs, by: \.tool).map { ToolUse($0.key, $0.value) }.sorted(using: order)
        let measured = tools.filter { $0.reports > 0 }
        let rows = all ? tools : measured
        let chosen = tools.first { $0.id == selected }
        let cost = measured.reduce(0) { $0 + $1.cost }, tokens = measured.reduce(0) { $0 + $1.input + $1.output }
        ScrollPage {
            if loading && showing == .picture { HomePlaceholder("Loading calls…") }
            else if showing == .picture {
                PictureTitle(failure != nil ? "The calls could not be read" : sentence(measured, cost), note: runs.isEmpty ? nil : "\(Words.money(cost)) estimated · \(Words.number(tokens)) tokens · \(Words.many(runs.count, "call")). Not a bill.")
                if measured.isEmpty {
                    Text(failure.map { $0 + " Nexus keeps trying." } ?? "Cost and tokens appear here over time and by tool once an agent asks Jev something.").font(.callout).foregroundStyle(.secondary)
                } else {
                    HomeSplit(showsDetail: chosen != nil || slot != nil) {
                        VStack(alignment: .leading, spacing: 20) {
                            if tools.count > measured.count { everyTool }
                            UsageOverTime(runs: runs.filter(reportsUse), selected: slot) { slot = $0; selected = nil }
                            ToolBars(tools: rows.map { ToolBar(id: $0.tool, name: $0.name, calls: $0.calls, tokens: $0.input + $0.output, cost: $0.cost) }, selected: selected) { selected = $0; slot = nil }
                        }
                    } detail: {
                        if let chosen { calls(chosen) } else if let slot { calls(at: slot) }
                    }
                }
            } else {
                HomeSplit(showsDetail: chosen != nil) { table(rows, cost, tokens, tools.count > measured.count) } detail: { if let chosen { calls(chosen) } }
            }
            More("How calls are spread", note: "By tool and by duration") { CallWorkload(runs: runs) }
            ImageCheckUse(runs: runs)
        }
    }

    private func sentence(_ measured: [ToolUse], _ cost: Double) -> String {
        if measured.isEmpty { return "No call in this period reported tokens or cost" }
        guard cost > 0, let top = measured.max(by: { $0.cost < $1.cost }) else {
            let most = measured.max { $0.input + $0.output < $1.input + $1.output }
            return "\(named(most?.name ?? "")) used the most tokens. No cost was reported"
        }
        if measured.filter({ $0.cost > 0 }).count == 1 { return "All the estimated cost is \(named(top.name)): \(Words.money(cost))" }
        return "\(named(top.name)) cost the most: \(Words.money(top.cost)) of \(Words.money(cost)) estimated"
    }
    private var everyTool: some View { Toggle("Tools without usage", isOn: $all).toggleStyle(.switch).controlSize(.small) }

    private func table(_ rows: [ToolUse], _ cost: Double, _ tokens: Double, _ hidden: Bool) -> some View {
        Panel("\(Words.money(cost)) estimated", note: "\(Words.number(tokens)) tokens · \(Words.number(Double(runs.count))) calls. Not a bill.", padded: false) {
            Table(rows, selection: $selected, sortOrder: $order) {
                TableColumn("Tool", value: \.name) { item in Text(item.name).lineLimit(1).help(item.tool) }.width(min: 110, ideal: 160)
                TableColumn("Calls", value: \.calls) { number(Words.number(Double($0.calls))) }.width(min: 44, ideal: 60, max: 80)
                TableColumn("Tokens in", value: \.input) { number(orDash($0.input, Words.number)) }.width(min: 60, ideal: 80, max: 110)
                TableColumn("Tokens out", value: \.output) { number(orDash($0.output, Words.number)) }.width(min: 60, ideal: 80, max: 110)
                TableColumn("Est. cost", value: \.cost) { number(orDash($0.cost, Words.money)) }.width(min: 70, ideal: 90, max: 120)
            }
            .alternatingRowBackgrounds(.disabled)
            .frame(height: homeTableHeight(rows.count))
            .overlay {
                if rows.isEmpty {
                    Text(loading ? "Loading calls…" : failure ?? "No call in this period reported tokens or cost.").font(.callout).foregroundStyle(.secondary).padding(.top, 20)
                }
            }
            .accessibilityLabel("Usage by tool")
        } accessory: {
            if hidden { everyTool }
        }
    }
    /// The calls of one slot of time chosen in the picture.
    private func calls(at start: Milliseconds) -> some View {
        let width = usageSlot(runs.filter(reportsUse))
        let found = runs.filter { reportsUse($0) && usageSlotStart($0.started, width) == start }
        return Panel(HomeFormat.stamp(start), note: Words.many(found.count, "call"), padded: false) {
            Table(found) {
                TableColumn("Call") { run in
                    Button(Words.tool(run.tool)) { router.open(.activity, "calls", run.id) }.buttonStyle(.link).help(HomeFormat.stamp(run.started))
                }.width(min: 100, ideal: 150)
                TableColumn("Tokens") { number(Words.number(($0.inputTokens ?? 0) + ($0.outputTokens ?? 0))) }.width(min: 46, ideal: 60)
                TableColumn("Est. cost") { number($0.estimatedJevUsd.map(Words.money) ?? "—") }.width(min: 70, ideal: 80)
            }
            .alternatingRowBackgrounds(.disabled)
            .frame(height: homeTableHeight(found.count))
            .accessibilityLabel("Calls of this time")
        } accessory: { HomeClose { slot = nil } }
    }
    private func number(_ text: String) -> some View { Text(text).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }

    private func calls(_ use: ToolUse) -> some View {
        Panel(use.name, note: "\(use.reports) of \(Words.many(use.calls, "call")) reported usage", padded: false) {
            Table(use.rows) {
                TableColumn("Call") { run in
                    Button(Words.time(run.started) + (run.usagePartial == true ? " (partial)" : "")) { router.open(.activity, "calls", run.id) }.buttonStyle(.link)
                }.width(min: 100, ideal: 150)
                TableColumn("Tokens") { number(reportsUse($0) ? Words.number(($0.inputTokens ?? 0) + ($0.outputTokens ?? 0)) : "—") }.width(min: 46, ideal: 60)
                TableColumn("Est. cost") { number($0.estimatedJevUsd.map(Words.money) ?? "—") }.width(min: 70, ideal: 80)
            }
            .alternatingRowBackgrounds(.disabled)
            .frame(height: homeTableHeight(use.calls))
            .accessibilityLabel("Calls of this tool")
        } accessory: { HomeClose { selected = nil } }
    }
}
