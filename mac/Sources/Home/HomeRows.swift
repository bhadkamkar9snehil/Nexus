// The agents on this Mac, and the computers, as rows. The bars are the recorded calls of the last hour. A file dropped on a
// computer is sent to it. Nothing here moves by itself.
import SwiftUI

struct HomeAgents: View {
    let agents: [HomeAgent], runs: [Run], now: Milliseconds
    @Environment(Router.self) private var router
    var body: some View {
        Panel("Agents", padded: false) {
            VStack(spacing: 0) {
                ForEach(agents) { agent in
                    if agent.id != agents.first?.id { Divider() }
                    let trace = CallTrace60(runs.filter { $0.computer == nil && clientName($0.client ?? "") == agent.name }, now: now)
                    Button { router.open(.calls, "calls", agent.query) } label: {
                        HomeRow(symbol: "sparkles", title: agent.name, text: agent.busy ? "Working" : HomeRow.calls(trace.count), trace: trace, lamp: agent.calls > 0 ? .green : nil)
                    }.buttonStyle(.plain)
                }
                if agents.isEmpty { Button { router.open(.settings, "apps") } label: { HomeRow(symbol: "sparkles", title: "Connect an app", opens: true) }.buttonStyle(.plain) }
            }
        }
    }
}

struct HomeComputers: View {
    let name: String, nodes: [Node], runs: [Run], now: Milliseconds, trouble: Bool
    @Binding var selected: String
    @Environment(Router.self) private var router
    @Local private var over = ""
    @Local private var work = DeviceWork()
    private static let most = 8

    var body: some View {
        let shown = Array(nodes.prefix(nodes.count > Self.most ? Self.most - 1 : Self.most)), all = CallTrace60(runs.filter { $0.source != "peer" }, now: now)
        Panel("Computers", padded: false) {
            VStack(spacing: 0) {
                Button { router.open(.settings, "health") } label: {
                    HomeRow(symbol: "laptopcomputer", title: name, text: trouble ? "Needs attention" : HomeRow.calls(all.count), trace: all, lamp: trouble ? .orange : .green)
                }.buttonStyle(.plain)
                ForEach(shown) { node in Divider(); device(node) }
                if nodes.count > shown.count { Divider(); Button { router.open(.devices) } label: { HomeRow(symbol: "desktopcomputer", title: "\(nodes.count - shown.count) more", opens: true) }.buttonStyle(.plain) }
                if nodes.isEmpty { Divider(); Button { router.open(.devices) } label: { HomeRow(symbol: "desktopcomputer", title: "Pair a computer", opens: true) }.buttonStyle(.plain) }
            }
        } accessory: {
            if !work.note.isEmpty { Text(work.note).font(.callout).foregroundStyle(.secondary).lineLimit(1).accessibilityAddTraits(.updatesFrequently) }
        }
    }
    private func device(_ node: Node) -> some View {
        let trace = CallTrace60(runs.filter { node.is($0.computer) }, now: now), chosen = selected == node.id, takes = node.device?.takesFiles == true
        let warned = trace.failed > 0 || (node.device?.daysLeft ?? 99) < 14
        return Button { selected = chosen ? "" : node.id } label: {
            HomeRow(symbol: node.symbol, title: node.id, text: node.online ? HomeRow.calls(trace.count) : node.state, trace: node.online ? trace : nil, lamp: !node.online ? nil : warned ? .orange : .green)
                .background(over == node.id ? Color.accentColor.opacity(0.2) : chosen ? Color.primary.opacity(0.08) : .clear)
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            guard takes, !files.isEmpty else { return false }
            work.send(files, to: node.id)
            return true
        } isTargeted: { over = $0 && takes ? node.id : over == node.id ? "" : over }
    }
}

private struct HomeRow: View {
    let symbol: String, title: String
    var text = "", trace: CallTrace60?, lamp: Color?, opens = false
    static func calls(_ count: Int) -> String { count > 0 ? Words.many(count, "call") + " in the last hour" : "Quiet" }
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).fontWeight(.medium).help(title)
                if !text.isEmpty { Text(text).font(.caption).foregroundStyle(.secondary) }
            }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            if let trace, trace.count > 0 { TraceBars(trace: trace).frame(width: 84, height: 22) }
            if opens { Image(systemName: "chevron.right").foregroundStyle(.secondary).accessibilityHidden(true) }
            else { Circle().fill(lamp ?? .clear).stroke(lamp == nil ? Color.secondary : .clear).frame(width: 8, height: 8).accessibilityHidden(true) }
        }.padding(.horizontal, 12).padding(.vertical, 8).contentShape(.rect).accessibilityElement(children: .combine)
    }
}
