// Agents: the agents of all computers, automations, shared knowledge, the tools, and the limits. Native form of
// monitor-ui/agents.tsx.
import SwiftUI

/// This computer's settings with the changes that are not saved yet. It stays while you move between the tabs.
@MainActor @Observable final class FleetDraft {
    private(set) var changed: JSON?
    let action = Action()
    var dirty: Bool { changed != nil }
    func config(_ inventory: FleetInventory) -> JSON { changed ?? inventory.config }
    func change(_ config: JSON) { changed = config }
    func discard() { changed = nil; action.note = "" }

    /// The Mac reads the list again now and not at its next turn.
    private func readAgain() async throws {
        _ = try await API.get("/api/fleet?refresh", as: JSON.self)
        let feed = FleetInventory.feed
        feed.stop(); feed.start()
        await feed.refresh()
    }
    func refresh() { action.run { try await self.readAgain() } }
    func save(_ inventory: FleetInventory) {
        let next = Self.clean(config(inventory))
        action.run {
            try await API.post("/api/fleet/config", next)
            try await self.readAgain()
            self.changed = nil
        }
    }

    /// Lists are typed with commas, so empty parts go before saving.
    static func clean(_ config: JSON) -> JSON {
        func trimmed(_ value: JSON?) -> JSON? {
            guard case .array(let items) = value else { return nil }
            return .init(items.compactMap(\.string).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        }
        var next = config
        next[field: "profiles"] = .array(config["profiles"].array.map { profile in
            var p = profile
            for key in ["aliases", "skills", "projects"] { p[field: key] = trimmed(p[field: key]) }
            p[field: "roles"] = p["roles"].isNull ? .array([]) : p["roles"]
            if !p["resources"].isNull {
                var resources = p["resources"]
                resources[field: "exclusive"] = trimmed(resources[field: "exclusive"]) ?? .array([])
                p[field: "resources"] = resources
            }
            return p
        })
        next[field: "routingPolicy"] = ["rules": .array(config["routingPolicy"]["rules"].array.map { rule in
            var r = rule
            r[field: "allowedPeers"] = trimmed(r[field: "allowedPeers"]) ?? .null
            r[field: "allowedModels"] = trimmed(r[field: "allowedModels"]) ?? .null
            r[field: "preferredTarget"] = .init(r["preferredTarget"].string.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 })
            return r
        })]
        return next
    }
}

struct AgentsPages: View {
    let tab: String, arg: String
    @Local private var draft = FleetDraft()
    private let inventory = FleetInventory.feed

    var body: some View {
        switch tab {
        case "tools": ToolsPage()
        case "knowledge": KnowledgePage()
        default: fleet
        }
    }
    private var fleet: some View {
        Group {
            if let inv = inventory.value, !draft.config(inv).isNull {
                if tab == "automation" {
                    AutomationPage(agents: inv.agents.filter { $0.runtime != "antigravity" }.map(\.address))
                } else {
                    VStack(spacing: 0) {
                        if draft.action.failed { ProblemText(draft.action.note).padding(8) }
                        if tab == "rules" { RulesPage(draft: draft, inventory: inv) } else { AgentListPage(draft: draft, inventory: inv) }
                    }.toolbar { saveButtons(inv) }
                }
            } else {
                Empty(draft.action.failed ? draft.action.note : inventory.error ?? "Loading agents…", symbol: "sparkles").frame(maxHeight: .infinity)
            }
        }.following(inventory)
    }
    @ToolbarContentBuilder private func saveButtons(_ inv: FleetInventory) -> some ToolbarContent {
        if draft.dirty {
            ToolbarItemGroup(placement: .primaryAction) {
                Button("Discard") { draft.discard() }.disabled(draft.action.busy)
                Button(draft.action.busy ? "Saving…" : "Save changes") { draft.save(inv) }.buttonStyle(.borderedProminent).disabled(draft.action.busy).keyboardShortcut("s")
            }
        }
    }
}
