import SwiftUI

private let shownRows = 5

/// This computer's load, as the service measures it.
private struct HostLoad: Decodable, Sendable {
    struct Observation: Decodable, Sendable { var cpuPercent: Double?, freeRamMiB: Double? }
    var observation: Observation?
}

/// One line of a list on the overview: what it is, who, and the state at the right.
private struct HomeItem: Identifiable {
    var id: String, route: Route, symbol: String, title: String, text: String
    var at: Milliseconds?, state: String?, alert = false
}

/// An event of a pipeline carries its commit and job times; here its result is enough.
private func headline(_ preview: String) -> String {
    let first = preview.replacingOccurrences(of: "^GitLab: ", with: "", options: .regularExpression).components(separatedBy: "; ")[0]
    return first.replacingOccurrences(of: " @[0-9a-f]{7,40}\\b", with: "", options: .regularExpression)
}
private func taskItem(_ work: WorkItem) -> HomeItem {
    HomeItem(id: work.id, route: work.route, symbol: "sparkles", title: work.name, text: work.agentAndComputer, at: work.when, state: work.state)
}

/// The first page: does anything need me, who is at work, and what happened.
struct OverviewPage: View {
    private let runs = Feeds.runs, runtime = Feeds.runtime, version = Feeds.version, peers = Feeds.peers, mail = Feeds.mail
    private let workflows = Feeds.workflows, jobs = Feeds.jobs, fleet = Feeds.fleet
    private let load = Feed<HostLoad>.at("/api/fleet/capacity")

    var body: some View {
        // Often enough for "just now".
        TimelineView(.periodic(from: .now, by: 5)) { context in page(context.date.timeIntervalSince1970 * 1000) }
            .following(runs).following(runtime).following(version).following(peers).following(mail)
            .following(workflows).following(jobs).following(fleet).following(load)
    }

    private func page(_ now: Milliseconds) -> some View {
        let calls = runs.value ?? [], tasks = WorkItem.all(workflows.value?.workflows ?? [], jobs.value?.jobs ?? [])
        let threads = mail.value?.threads ?? []
        let needed = waiting(tasks, threads, now)
        let running = tasks.filter { $0.state == "running" || $0.state == "working" }.map(taskItem)
        let recent = recentItems(tasks, threads)
        let loading = runs.value == nil && runs.error == nil
        let results = HomeList(title: "Recent results and messages", items: recent, now: now, all: Route(.work, "tasks"))
        return ScrollPage {
            headlineView(needed.count, AgentLane.all(calls), loading: loading, unread: runs.value == nil && runs.error != nil, now: now)
            OverviewComputers(info: peers.value, agents: fleet.value?.agents ?? [], own: fleet.value?.own ?? "", load: load.value?.observation, runtime: runtime.value)
            if !needed.isEmpty { HomeList(title: "Needs you", items: needed, now: now, all: Route(.work, "tasks")) }
            AgentTimeline(runs: calls, registered: (runtime.value?.agents ?? []).filter(\.registered).map(\.name), now: now, loading: loading, failure: runs.value == nil ? runs.error : nil)
            if !running.isEmpty && !recent.isEmpty {
                let working = HomeList(title: "Working now", items: running, now: now, all: Route(.work, "tasks"))
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 16) { working.frame(minWidth: 390, idealWidth: 390); results.frame(minWidth: 390, idealWidth: 390) }
                    VStack(alignment: .leading, spacing: 16) { working; results }
                }
            } else if !running.isEmpty {
                HomeList(title: "Working now", items: running, now: now, all: Route(.work, "tasks"))
            } else { results }
        }
    }

    private func waiting(_ tasks: [WorkItem], _ threads: [ThreadSummary], _ now: Milliseconds) -> [HomeItem] {
        var items = (runtime.value?.checks ?? []).filter(\.unhealthy).map {
            HomeItem(id: "check " + $0.id, route: Route(.activity, "health"), symbol: "exclamationmark.triangle", title: $0.name + " needs attention", text: $0.summary, alert: true)
        }
        // A failure is only news for a day.
        items += tasks.filter { $0.needsPerson && ($0.state != "failed" || now - ($0.when ?? 0) < 86_400_000) }.map(taskItem)
        items += threads.filter { $0.unread > 0 }.map {
            HomeItem(id: "mail " + $0.peer, route: Route(.messages, "", $0.peer), symbol: "bubble.left.and.bubble.right", title: "\(Words.many($0.unread, "new message")) from \($0.peer)", text: headline($0.latest?.preview ?? ""), at: $0.latest?.at)
        }
        if version.value?.newer == true, let latest = version.value?.latest {
            items.append(HomeItem(id: "update", route: Route(.settings, "updates"), symbol: "arrow.down.circle", title: "Nexus \(latest) is available", text: "Install it in Settings"))
        }
        return items
    }
    /// Finished tasks and read messages. Calls are in the timeline.
    private func recentItems(_ tasks: [WorkItem], _ threads: [ThreadSummary]) -> [HomeItem] {
        var items = tasks.filter { $0.ended && !$0.needsPerson }.map(taskItem)
        items += threads.compactMap { thread in
            guard thread.unread == 0, let latest = thread.latest else { return nil }
            return HomeItem(id: "read " + thread.peer, route: Route(.messages, "", thread.peer), symbol: "bubble.left.and.bubble.right", title: headline(latest.preview),
                            text: latest.box == "out" ? "You to " + thread.peer : "From " + thread.peer, at: latest.at)
        }
        return items.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
    }

    /// The answer to the first question: does anything need me? Then who is at work, or was last.
    private func headlineView(_ needed: Int, _ lanes: [AgentLane], loading: Bool, unread: Bool, now: Milliseconds) -> some View {
        let busy = lanes.filter { $0.active(now) }.map(\.name)
        var line = ""
        if !busy.isEmpty {
            line = (busy.count > 2 ? "\(busy.count) agents" : busy.joined(separator: " and ")) + (busy.count > 1 ? " are" : " is") + " working now"
        } else if let last = lanes.first {
            var when = Words.moment(last.last, now: Words.date(now))
            if when.hasPrefix("J") || when.hasPrefix("Y") { when = when.prefix(1).lowercased() + when.dropFirst() }
            line = "\(last.name) was the last to work, \(when)"
        }
        return VStack(alignment: .leading, spacing: 3) {
            Text(loading ? "Looking…" : unread && needed == 0 ? "Nexus cannot read its records" : needed > 0 ? "\(Words.many(needed, "thing")) \(needed == 1 ? "needs" : "need") you" : "Nothing needs you")
                .font(.title.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if !loading && !line.isEmpty { Text(line).font(.title3).foregroundStyle(.secondary).lineLimit(2).help(line) }
        }
    }
}

/// A titled list of at most five entries; an empty one is left out.
private struct HomeList: View {
    let title: String, items: [HomeItem], now: Milliseconds, all: Route
    @Environment(Router.self) private var router
    var body: some View {
        if !items.isEmpty {
            Panel(title, padded: false) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(items.prefix(shownRows).enumerated()), id: \.element.id) { index, item in
                        if index > 0 { Divider() }
                        HomeRowButton(open: { router.open(item.route) }) { row(item) }
                    }
                    if items.count > shownRows {
                        Divider()
                        Button("\(items.count - shownRows) more") { router.open(all) }.buttonStyle(.link).padding(10)
                    }
                }
            }
        }
    }
    private func row(_ item: HomeItem) -> some View {
        HStack(spacing: 10) {
            Image(systemName: item.symbol).foregroundStyle(item.alert ? Color.warningText : .secondary).frame(width: 18).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(item.title).fontWeight(.medium).help(item.title)
                Text(item.text).font(.caption).foregroundStyle(.secondary).help(item.text)
            }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .trailing, spacing: 1) {
                if let state = item.state { StateLabel(state) }
                if let at = item.at { Text(Words.moment(at, now: Words.date(now))).font(.caption).foregroundStyle(.secondary).monospacedDigit() }
            }.fixedSize()
        }
    }
}

private struct HomeRowButton<Content: View>: View {
    let open: () -> Void
    @ViewBuilder let content: () -> Content
    @Local private var hovered = false
    var body: some View {
        Button(action: open) { content().padding(.horizontal, 12).padding(.vertical, 8).contentShape(.rect) }
            .buttonStyle(.plain).background(hovered ? Color.group : .clear).onHover { hovered = $0 }
            .accessibilityElement(children: .combine)
    }
}

/// This Mac and the paired computers, with what each is doing.
private struct OverviewComputers: View {
    let info: PeerInfo?, agents: [Agent], own: String, load: HostLoad.Observation?, runtime: RuntimeReport?
    @Environment(Router.self) private var router

    var body: some View {
        let bad = runtime?.checks.contains(where: \.unhealthy) == true
        let facts = [load?.cpuPercent.map { "\(Int($0.rounded()))% processor" }, load?.freeRamMiB.map { String(format: "%.1f GB free", $0 / 1024) }, agentsOn(own)]
        let center = MapNode(id: "", name: info?.own?.name ?? "This computer", symbol: "laptopcomputer", state: runtime == nil ? nil : bad ? "attention" : "online",
                             label: bad ? "Needs attention" : "This computer", facts: facts.compactMap { $0 }.joined(separator: " · "))
        var others = mapOrder(info?.peers ?? []).map { peer in
            let known = peer.online == true ? [peer.routeName.map { "over " + $0 }, agentsOn(peer.name)] : ["Messages wait until it is back"]
            return MapNode(id: peer.name, name: peer.name, symbol: "desktopcomputer", state: peer.status.lowercased(), label: peer.status,
                           facts: known.compactMap { $0 }.joined(separator: " · "), link: peer.mapLink)
        }
        if info != nil && others.isEmpty {
            others = [MapNode(id: "+", name: "Pair a computer", symbol: "plus", state: nil, label: nil, facts: "Use its tools and agents")]
        }
        return ComputerMap(center: center, others: others) { node in
            router.open(node.id == "+" ? Route(.settings, "devices") : node.id.isEmpty ? Route(.activity, "health") : Route(.messages, "", node.id))
        }
    }
    /// The agents of a computer that can take work, and which of them are at it.
    private func agentsOn(_ peer: String) -> String? {
        let ready = agents.filter { $0.peer == peer && $0.enabled && $0.available }, busy = ready.filter { $0.busy == true }
        if !busy.isEmpty { return busy.map(\.id).joined(separator: ", ") + (busy.count > 1 ? " are" : " is") + " working" }
        return ready.isEmpty ? nil : "Agents: " + ready.map(\.id).joined(separator: ", ")
    }
}
