// The agents of this computer and the others, with the editor beside them.
import SwiftUI

private struct AgentRow: Identifiable {
    let id: String, name: String, runtime: String, model: String?, state: String, turns: String
    var kind: String { Words.plain(runtime) + (model.map { " " + $0 } ?? "") }
}

struct AgentListPage: View {
    let draft: FleetDraft, inventory: FleetInventory
    private let jobs = Feeds.jobs
    @Local private var index = -1
    @Local private var order: [KeyPathComparator<AgentRow>] = []
    @AppStorage("showing.agents") private var showing = Showing.picture

    private var config: JSON { draft.config(inventory) }
    private var profiles: [JSON] { config["profiles"].array }

    /// The agent that answers by default must stay one that exists and is on.
    private func put(_ next: [JSON]) {
        var changed = config
        changed[field: "profiles"] = .array(next)
        let keep = next.contains { $0["enabled"].bool == true && $0["id"].string == config["defaultAgent"].string }
        changed[field: "defaultAgent"] = keep ? config["defaultAgent"] : .null
        draft.change(changed)
    }
    private func add() {
        let blank: JSON = ["id": "", "runtime": "claude", "model": nil, "effort": nil, "workspace": nil, "executable": nil, "enabled": true, "allowFull": false,
                           "capabilities": .init(FleetChoices.kinds), "priority": 50, "maxPromptChars": 12000]
        put(profiles + [blank]); index = profiles.count - 1
    }

    var body: some View {
        let chosen = profiles.indices.contains(index) ? index : -1
        ListDetail(detailWidth: 420, showsDetail: chosen >= 0) {
            VStack(spacing: 0) {
                if showing == .list { table(chosen) } else { picture(chosen) }
                footer
                Divider()
                defaultAnswer
            }
        } detail: {
            if chosen >= 0 {
                AgentEditor(profile: Binding(get: { profiles.indices.contains(chosen) ? profiles[chosen] : .null }, set: { next in
                    var all = profiles
                    guard all.indices.contains(chosen) else { return }
                    all[chosen] = next
                    put(all)
                }), runtime: inventory.runtimes.first { $0.runtime == profiles[chosen]["runtime"].string }, accounts: config["accounts"].array,
                options: FleetChoices.suggestions(profiles: profiles, jobs: jobs.value?.jobs ?? []),
                remove: { var all = profiles; all.remove(at: chosen); index = -1; put(all) }, close: { index = -1 })
                .id(chosen)
            }
        }
        .following(jobs)
        .toolbar {
            ToolbarItem(placement: .primaryAction) { ShowingPicker(showing: $showing) }
            if !draft.dirty {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button(inventory.checking == true ? "Checking…" : "Check now", systemImage: "arrow.clockwise") { draft.refresh() }.disabled(inventory.checking == true || draft.action.busy).help(inventory.checking == true ? "Checking…" : "Check now")
                    Button("Add agent", systemImage: "plus", action: add).help("Add agent").disabled(profiles.count >= 24)
                }
            }
        }
    }

    private func mine(_ position: Int, _ profile: JSON) -> AgentRow {
        let id = profile["id"].string ?? "", agent = inventory.agents.first { $0.peer == inventory.own && $0.id == id }
        return AgentRow(id: "mine:\(position)", name: id.isEmpty ? "New agent" : id, runtime: profile["runtime"].string ?? agent?.runtime ?? "", model: profile["model"].string ?? agent?.model,
                        state: agent?.state ?? "not saved", turns: turns(agent))
    }
    private func turns(_ agent: FleetAgent?) -> String {
        guard let agent else { return "—" }
        return "\(agent.recentTurns ?? 0)" + (agent.maxTurnsPerHour.map { " of \($0)" } ?? "")
    }
    private func picture(_ chosen: Int) -> some View {
        let own = profiles.enumerated().map { position, profile in
            let id = profile["id"].string ?? "", row = mine(position, profile), agent = inventory.agents.first { $0.peer == inventory.own && $0.id == id }
            return AgentCard(id: row.id, name: row.name, runtime: row.kind, state: row.state, turns: agent.map { $0.recentTurns ?? 0 }, limit: agent?.maxTurnsPerHour, computer: inventory.own + ", this computer", editable: true)
        }
        let others = inventory.agents.filter { $0.peer != inventory.own }.map { a in
            AgentCard(id: a.address, name: a.id, runtime: Words.plain(a.runtime) + (a.model.map { " " + $0 } ?? ""), state: a.state, turns: a.recentTurns ?? 0, limit: a.maxTurnsPerHour, computer: a.peer, editable: false)
        }
        return AgentPicture(cards: own + others, selected: chosen < 0 ? nil : "mine:\(chosen)") { index = Int($0.dropFirst(5)) ?? -1 }
    }
    private func table(_ chosen: Int) -> some View {
        let peers = inventory.agents.map(\.peer).reduce(into: [String]()) { if $1 != inventory.own, !$0.contains($1) { $0.append($1) } }
        var own = profiles.enumerated().map(mine)
        own.sort(using: order)
        let selection = Binding<String?>(get: { chosen < 0 ? nil : "mine:\(chosen)" }, set: { id in
            index = id.flatMap { $0.hasPrefix("mine:") ? Int($0.dropFirst(5)) : nil } ?? -1
        })
        return Table(of: AgentRow.self, selection: selection, sortOrder: $order) {
            TableColumn("Agent", value: \.name) { Text($0.name).lineLimit(1).truncationMode(.middle).help($0.name) }.width(min: 90, ideal: 160)
            TableColumn("Runtime", value: \.kind) { Text($0.kind).lineLimit(1).help($0.kind) }.width(min: 90, ideal: 160)
            TableColumn("State", value: \.state) { StateLabel($0.state.replacingOccurrences(of: " ", with: "_"), label: Words.plain($0.state)) }.width(min: 130, ideal: 150)
            TableColumn("Turns this hour", value: \.turns) { Text($0.turns).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }.width(min: 60, ideal: 90)
        } rows: {
            Section(inventory.own + ", this computer") { ForEach(own) { TableRow($0) } }
            ForEach(peers, id: \.self) { peer in
                Section(peer) {
                    ForEach(inventory.agents.filter { $0.peer == peer }.map { AgentRow(id: $0.address, name: $0.id, runtime: $0.runtime, model: $0.model, state: $0.state, turns: turns($0)) }.sorted(using: order)) { TableRow($0) }
                }
            }
        }.alternatingRowBackgrounds(.disabled)
    }
    @ViewBuilder private var footer: some View {
        let listed = Set(inventory.agents.map(\.peer))
        let absent = inventory.peers.filter { !listed.contains($0.peer) && $0.peer != inventory.own }.map { "\($0.peer): \(Words.plain($0.status ?? "").lowercased())" }
        let missing = inventory.runtimes.filter { $0.available != true }.map { Words.plain($0.runtime) }
        let notes = absent + (missing.isEmpty ? [] : [missing.joined(separator: " and ") + " not installed here"])
        if profiles.isEmpty { footnote("No agents here yet. Add one to let Nexus start Claude or Codex for you.") }
        if !notes.isEmpty { footnote(notes.joined(separator: " · ")) }
    }
    private func footnote(_ text: String) -> some View {
        Text(text).font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 6).textSelection(.enabled)
    }
    private var defaultAnswer: some View {
        let value = Binding<String>(get: { config["defaultAgent"].string ?? "" }, set: { var next = config; next[field: "defaultAgent"] = $0.isEmpty ? .null : .string($0); draft.change(next) })
        let names = profiles.filter { $0["enabled"].bool == true && $0["id"].string?.isEmpty == false && $0["runtime"].string != "antigravity" }.compactMap { $0["id"].string }
        return More("Who answers messages", note: config["defaultAgent"].string ?? (config["autoRoute"].bool == true ? "Best match" : "Automatic")) {
            VStack(alignment: .leading, spacing: 8) {
                Picker("Default agent", selection: value) {
                    Text("Automatic").tag("")
                    ForEach(names, id: \.self) { Text($0).tag($0) }
                }.frame(maxWidth: 360)
                HintToggle("Pick the best agent for each message", hint: "When no default agent is set",
                           isOn: Binding(get: { config["autoRoute"].bool == true }, set: { var next = config; next[field: "autoRoute"] = .bool($0); draft.change(next) }))
            }
        }.padding(.horizontal, 16).padding(.vertical, 10)
    }
}
