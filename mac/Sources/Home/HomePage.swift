// Home: the bench with agents, this Mac and the other devices, then what needs the owner and what happened.
// Native form of monitor-ui/home.tsx.
import SwiftUI

private let knownClients = ["claude-code": "Claude Code", "codex-mcp-client": "Codex", "claude-ai": "Claude Desktop", "shared-harness-cli": "Command line", "hermes": "Hermes", "hermes-agent": "Hermes", "t3-code": "T3 Code"]
func clientName(_ client: String) -> String {
    if let known = knownClients[client] { return known }
    let name = client.replacingOccurrences(of: "-", with: " ").trimmingCharacters(in: .whitespaces)
    return Words.plain(name.isEmpty ? "Unknown client" : name)
}

/// An app whose agents use Nexus on this Mac.
struct BenchAgent: Identifiable {
    var name: String, query = "", calls = 0, last: Milliseconds = 0, busy = false
    var id: String { name }
    static func all(_ runs: [Run], _ runtime: RuntimeReport?, _ now: Milliseconds) -> [BenchAgent] {
        var found: [String: BenchAgent] = [:]
        for run in runs where run.computer == nil && run.client != "shared-harness-cli" {
            let name = clientName(run.client ?? "")
            var agent = found[name] ?? BenchAgent(name: name, query: run.client ?? "")
            agent.calls += 1
            agent.last = max(agent.last, run.started)
            if run.recent(now) { agent.busy = true }
            found[name] = agent
        }
        let idle = (runtime?.agents ?? []).filter { $0.registered && found[$0.name] == nil }.map { BenchAgent(name: $0.name) }
        return Array((found.values.sorted { $0.last > $1.last } + idle).prefix(5))
    }
}

private struct HomeItem: Identifiable {
    var id: String, route: Route, symbol: String, title: String, text: String, at: Milliseconds? = nil, calls = 0, failed = 0, alert = false
}

struct HomePage: View {
    let chosen: String
    private let runs = Feeds.runs, runtime = Feeds.runtime, version = Feeds.version, peers = Feeds.peers, mail = Feeds.mail, net = Feeds.tailnet, admin = Feeds.admin
    @Local private var selected = ""

    var body: some View {
        // Often enough for "Just now" and for a wire that calls pass through. The choice is read here: a change of it inside the
        // timeline alone would only show at the next tick.
        let selected = selected
        TimelineView(.periodic(from: .now, by: 10)) { page($0.date.timeIntervalSince1970 * 1000, selected) }
            .following(runs).following(runtime).following(version).following(peers).following(mail).following(net).following(admin)
            .onChange(of: chosen, initial: true) { if !chosen.isEmpty { self.selected = chosen } }
    }
    private func page(_ now: Milliseconds, _ selected: String) -> some View {
        let calls = runs.value ?? [], nodes = Node.all(net.value, peers.value), node = nodes.first { $0.id == selected || $0.peer?.name == selected }
        let needed = waiting(nodes), lately = lately(calls)
        return ListDetail(detailWidth: 320, showsDetail: node != nil) {
            GeometryReader { room in
                ScrollView {
                    VStack(spacing: 0) {
                        ScrollView(.horizontal) {
                            Bench(name: net.value?.own.name ?? peers.value?.own?.name ?? "This computer", agents: BenchAgent.all(calls, runtime.value, now), nodes: nodes, runs: calls, now: now,
                                  trouble: runtime.value?.checks.contains(where: \.unhealthy) == true, selected: $selected, width: max(900, room.size.width))
                        }.scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                        let main = HomeList(title: "Lately", items: lately, now: now, all: true, empty: runs.value == nil && runs.error == nil ? "Loading…" : runs.value == nil ? runs.error ?? "" : "No calls yet")
                        Group {
                            if needed.isEmpty { main }
                            else if room.size.width > 760 { HStack(alignment: .top, spacing: 16) { HomeList(title: "Needs you", items: needed, now: now); main } }
                            else { VStack(spacing: 16) { HomeList(title: "Needs you", items: needed, now: now); main } }
                        }.padding(16)
                    }
                }
            }
        } detail: { if let node { DeviceInspector(node: node, runs: calls, now: now) { self.selected = "" }.id(node.id) } }
    }

    private func waiting(_ nodes: [Node]) -> [HomeItem] {
        var items = (mail.value?.threads ?? []).filter { $0.unread > 0 }.map {
            HomeItem(id: "mail " + $0.peer, route: Route(.messages, "", $0.peer), symbol: "bubble.left.and.bubble.right", title: "\(Words.many($0.unread, "new message")) from \($0.peer)", text: $0.latest?.preview ?? "", at: $0.latest?.at)
        }
        items += (admin.value?.devices ?? []).filter { $0.waiting == true }.map {
            HomeItem(id: "join " + $0.id, route: Route(.devices, "access"), symbol: "person.badge.plus", title: $0.name + " wants to join", text: "Approve it in Access", alert: true)
        }
        items += nodes.compactMap { node -> HomeItem? in
            guard let device = node.device, device.mine == true, let days = device.daysLeft, days > -30, days < 14 else { return nil }
            return HomeItem(id: "key " + node.id, route: Route(.devices, "access"), symbol: "key", title: days > 0 ? "\(node.id) signs out of Tailscale in \(Words.many(days, "day"))" : node.id + " is signed out of Tailscale", text: "Sign in there again", alert: true)
        }
        items += (runtime.value?.checks ?? []).filter(\.unhealthy).map {
            HomeItem(id: "check " + $0.id, route: Route(.settings, "health"), symbol: "exclamationmark.triangle", title: $0.name + " needs attention", text: $0.summary, alert: true)
        }
        if version.value?.newer == true, let latest = version.value?.latest {
            items.append(HomeItem(id: "update", route: Route(.settings, "updates"), symbol: "arrow.down.circle", title: "Nexus \(latest) is available", text: "Install it in Settings"))
        }
        return items
    }
    /// Calls by the same agent, without a pause of ten minutes, are one piece of work.
    private func lately(_ runs: [Run]) -> [HomeItem] {
        struct Stretch { var who: String, client: String, remote: Bool, tools: [String: Int], from: Milliseconds, to: Milliseconds, calls: Int, failed: Int }
        var all: [Stretch] = [], open: [String: Int] = [:]
        for run in runs.sorted(by: { $0.started > $1.started }) where run.source != "peer" { // deliveries between computers; the messages themselves are listed
            let who = run.computer ?? clientName(run.client ?? "")
            if let index = open[who], all[index].from - run.started < 600_000 {
                all[index].tools[run.tool, default: 0] += 1; all[index].from = run.started; all[index].calls += 1; if run.failed { all[index].failed += 1 }
            } else {
                open[who] = all.count
                all.append(Stretch(who: who, client: run.client ?? "", remote: run.computer != nil, tools: [run.tool: 1], from: run.started, to: run.started, calls: 1, failed: run.failed ? 1 : 0))
            }
        }
        var items = all.map { work in
            let tools = work.tools.sorted { ($1.value, $0.key) < ($0.value, $1.key) }.map { Words.tool($0.key) }
            return HomeItem(id: "\(work.who) \(work.to)", route: Route(.calls, "calls", work.client), symbol: work.remote ? "desktopcomputer" : "sparkles", title: work.who,
                            text: tools.prefix(3).joined(separator: ", ") + (tools.count > 3 ? " and \(tools.count - 3) more" : ""), at: work.to, calls: work.calls, failed: work.failed)
        }
        items += (mail.value?.threads ?? []).compactMap { thread -> HomeItem? in
            guard thread.unread == 0, let latest = thread.latest else { return nil }
            return HomeItem(id: "read " + thread.peer, route: Route(.messages, "", thread.peer), symbol: "bubble.left.and.bubble.right", title: latest.box == "out" ? "You wrote to " + thread.peer : "Message from " + thread.peer, text: latest.preview, at: latest.at)
        }
        return Array(items.sorted { ($0.at ?? 0) > ($1.at ?? 0) }.prefix(8))
    }
}

private struct HomeList: View {
    let title: String, items: [HomeItem], now: Milliseconds
    var all = false, empty = ""
    @Environment(Router.self) private var router
    var body: some View {
        Panel(title, padded: false) {
            VStack(spacing: 0) {
                ForEach(items) { item in
                    if item.id != items.first?.id { Divider() }
                    Button { router.open(item.route) } label: { row(item) }.buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
                }
                if items.isEmpty { Empty(empty) }
            }
        } accessory: { if all { Button("All calls") { router.open(.calls) }.buttonStyle(.link) } }
    }
    private func row(_ item: HomeItem) -> some View {
        HStack(spacing: 10) {
            Image(systemName: item.symbol).foregroundStyle(item.alert ? Color.warningText : .secondary).frame(width: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(item.title).fontWeight(.medium).help(item.title)
                Text(item.text.split(whereSeparator: \.isNewline).joined(separator: " ")).font(.caption).foregroundStyle(.secondary)
            }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .trailing, spacing: 1) {
                if item.calls > 0 { HStack(spacing: 4) { Text(Words.many(item.calls, "call")); if item.failed > 0 { Text("\(item.failed) failed").foregroundStyle(Color.dangerText) } } }
                if let at = item.at { Text(Words.moment(at, now: Words.date(now))).foregroundStyle(.secondary) }
            }.font(.caption).monospacedDigit().fixedSize()
        }.padding(.horizontal, 12).padding(.vertical, 8).contentShape(.rect)
    }
}
