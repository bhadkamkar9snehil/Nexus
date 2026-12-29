// Rules & limits: what this computer may run, which agent gets a task and shared subscriptions.
// From monitor-ui/agents.tsx, limits.tsx and fleet-controls.tsx.
import SwiftUI

struct RulesPage: View {
    let draft: FleetDraft, inventory: FleetInventory

    private var config: JSON { draft.config(inventory) }
    private func set(_ key: String, _ value: JSON) { var next = config; next[field: key] = value; draft.change(next) }

    var body: some View {
        let rules = config["routingPolicy"]["rules"].array, accounts = config["accounts"].array
        Form {
            Section {
                More("Limits for this computer", note: "CPU, memory, turns and tokens") {
                    CapacityLimits(policy: Binding(get: { config["resources"].isNull ? Self.hostDefault : config["resources"] }, set: { set("resources", $0) }))
                }
            }
            Section {
                More("Which agent gets a task", note: rules.isEmpty ? "No rules" : Words.many(rules.count, "rule")) {
                    RoutingRules(rules: Binding(get: { config["routingPolicy"]["rules"].array }, set: { set("routingPolicy", ["rules": .array($0)]) }))
                }
            }
            Section {
                More("Shared subscriptions", note: accounts.isEmpty ? "None" : Words.many(accounts.count, "account")) {
                    Subscriptions(accounts: Binding(get: { config["accounts"].array }, set: { set("accounts", .array($0)) }), summary: inventory.accounts,
                                  inUse: config["profiles"].array.compactMap { $0["accountBucket"].string })
                }
            }
            Section { More("How agents have done", note: "Time, tokens and accepted results") { Outcomes() } }
            Section { More("Compare routing choices", note: "Replays finished tasks") { PolicyReplay(dirty: draft.dirty, changed: { draft.refresh() }) } }
            Section { More("Folders in use", note: "Full execution on this computer") { Workspaces() } }
        }.formStyle(.grouped)
    }
    private static let hostDefault: JSON = ["maxConcurrent": 4, "maxCpuPercent": 100, "minFreeRamMiB": 0, "maxTurnsPerHour": nil, "maxTokensPerHour": nil]
}

private struct CapacityLimits: View {
    @Binding var policy: JSON
    private let feed = Feed<JSON>.at("/api/fleet/capacity", every: .seconds(5))
    private static let fields = [("maxConcurrent", "Agents running at once"), ("maxCpuPercent", "Most CPU to use (%)"), ("minFreeRamMiB", "Memory to keep free (MB)"),
                                 ("maxTurnsPerHour", "Turns per hour"), ("maxTokensPerHour", "Reported tokens per hour")]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error = feed.error { ProblemText(error) }
            if let now = feed.value, !now["observation"].isNull { observation(now) }
            ForEach(Self.fields, id: \.0) { key, label in TextField(label, text: $policy.number(key, optional: true), prompt: Text("No limit")) }
            Text("Only work that Nexus starts here counts. Your provider's own allowance is not known.").font(.caption).foregroundStyle(.secondary)
        }.following(feed)
    }
    private func observation(_ now: JSON) -> some View {
        let seen = now["observation"], budget = now["budget"]
        let unknown = budget["unknownUsage"].int ?? 0, running = now["reservations"].array.count, turns = budget["turns"].int ?? 0, tokens = budget["reportedTokens"].number ?? 0
        return VStack(alignment: .leading, spacing: 8) {
            UseBar(label: "Agents running", used: Double(running), limit: policy["maxConcurrent"].number, value: "\(running)")
            if let cpu = seen["cpuPercent"].number { UseBar(label: "CPU", used: cpu, limit: policy["maxCpuPercent"].number, value: "\(Words.number(cpu))%") }
            UseBar(label: "Turns in the last hour", used: Double(turns), limit: policy["maxTurnsPerHour"].number, value: "\(turns)")
            UseBar(label: "Tokens reported", used: tokens, limit: policy["maxTokensPerHour"].number, value: Words.number(tokens))
            Text([String(format: "%.1f GB memory free", (seen["freeRamMiB"].number ?? 0) / 1024), unknown > 0 ? "\(unknown) turns did not report tokens" : nil].compactMap { $0 }.joined(separator: " · "))
            ForEach(Array(seen["gpus"].array.enumerated()), id: \.offset) { _, gpu in
                Text("GPU \(gpu["index"].int ?? 0): \(gpu["freeMiB"].int ?? 0) / \(gpu["totalMiB"].int ?? 0) MiB free; \(gpu["utilization"].int ?? 0)% utilization")
            }
            ForEach(now["profiles"].object.sorted { $0.key < $1.key }.filter { !$0.value.array.isEmpty }, id: \.key) { id, reasons in
                Label("\(id): \(reasons.strings.joined(separator: "; "))", systemImage: "exclamationmark.triangle").foregroundStyle(Color.warningText)
            }
        }.textSelection(.enabled)
    }
}

/// What is used now against the limit set for it; no bar without a limit.
private struct UseBar: View {
    let label: String, used: Double, limit: Double?, value: String
    var body: some View {
        HStack(spacing: 10) {
            Text(label).frame(width: 160, alignment: .leading)
            if let limit, limit > 0 { CapacityBar(fraction: used / limit, color: used >= limit ? .markWaiting : .markNormal) } else { Spacer(minLength: 0) }
            Text(value + (limit.map { " of " + Words.number($0) } ?? ", no limit")).font(.callout).monospacedDigit().foregroundStyle(.secondary).frame(width: 130, alignment: .trailing)
        }.accessibilityElement(children: .combine)
    }
}

private let routedRuntimes = ["claude", "codex", "hermes"]

private struct RoutingRules: View {
    @Binding var rules: [JSON]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Rules narrow down which agent may take a task. When several match, all of their limits apply.").foregroundStyle(.secondary)
            ForEach(rules.indices, id: \.self) { index in
                rule(Binding(get: { rules.indices.contains(index) ? rules[index] : .null }, set: { if rules.indices.contains(index) { rules[index] = $0 } })) { rules.remove(at: index) }
                Divider()
            }
            Button("Add rule", systemImage: "plus") {
                rules.append(["project": nil, "kind": nil, "strategy": nil, "allowedRuntimes": nil, "allowedPeers": nil, "requireKnownQuota": false, "denyFull": false])
            }.disabled(rules.count >= 32)
        }
    }
    private func rule(_ rule: Binding<JSON>, remove: @escaping () -> Void) -> some View {
        let value = rule.wrappedValue
        let limits = ["allowedPeers", "allowedRuntimes", "allowedModels", "allowedEfforts", "localOnly", "requireProjectMembership", "requireKnownQuota", "denyFull"]
            .filter { !value[$0].isNull && value[$0].bool != false }.count
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("\(value["project"].string ?? "All projects") / \(value["kind"].string ?? "All kinds")").fontWeight(.semibold).lineLimit(1)
                Spacer()
                Button("Remove", action: remove)
            }
            TextField("Project", text: rule.text("project", emptyIsNull: true), prompt: Text("All projects"))
            Picker("Kind of work", selection: rule.text("kind", emptyIsNull: true)) {
                Text("All kinds").tag("")
                ForEach(FleetChoices.kinds, id: \.self) { Text(Words.plain($0)).tag($0) }
            }
            Picker("Prefer", selection: rule.text("strategy", emptyIsNull: true)) {
                Text("No preference").tag(""); Text("Profile priority").tag("priority"); Text("Fastest so far").tag("fastest"); Text("Fewest tokens so far").tag("lowest_tokens")
            }
            TextField("Preferred agent", text: rule.text("preferredTarget", emptyIsNull: true), prompt: Text("computer/agent, or automatic"))
            Picker("When unavailable", selection: rule.text("onUnavailable", emptyIsNull: true)) {
                Text("Wait").tag(""); Text("Use another agent").tag("fallback"); Text("Ask me").tag("escalate")
            }
            More("Limits", note: limits > 0 ? "\(limits)" : "None") { self.limits(rule) }
        }
    }
    /// A limit is on when its list exists, even while it is empty.
    private func only(_ rule: Binding<JSON>, _ key: String, start: JSON = []) -> Binding<Bool> {
        Binding(get: { !rule.wrappedValue[key].isNull }, set: { rule.wrappedValue[field: key] = $0 ? start : .null })
    }
    private func member(_ rule: Binding<JSON>, _ key: String, _ name: String) -> Binding<Bool> {
        Binding(get: { rule.wrappedValue[key].strings.contains(name) }, set: { on in
            let others = rule.wrappedValue[key].strings.filter { $0 != name }
            rule.wrappedValue[field: key] = .init(on ? rule.wrappedValue[key].strings + [name] : others)
        })
    }
    private func limits(_ rule: Binding<JSON>) -> some View {
        let value = rule.wrappedValue
        return VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Toggle("Only these computers", isOn: only(rule, "allowedPeers"))
                Toggle("Only these runtimes", isOn: only(rule, "allowedRuntimes", start: .init(routedRuntimes)))
                Toggle("Only these models", isOn: only(rule, "allowedModels"))
                Toggle("Only these effort levels", isOn: only(rule, "allowedEfforts"))
                Toggle("Only this computer", isOn: rule.flag("localOnly"))
                Toggle("Only agents of the project", isOn: rule.flag("requireProjectMembership"))
                Toggle("Only agents that report their quota", isOn: rule.flag("requireKnownQuota"))
                Toggle("No Full execution", isOn: rule.flag("denyFull"))
            }.toggleStyle(.checkbox)
            if !value["allowedPeers"].isNull { TextField("Computers, separated by commas", text: rule.commas("allowedPeers")) }
            if !value["allowedModels"].isNull { TextField("Models, separated by commas", text: rule.commas("allowedModels")) }
            if !value["allowedEfforts"].isNull { choices("Allowed effort", ["low", "medium", "high", "max", "xhigh"], rule, "allowedEfforts") }
            if !value["allowedRuntimes"].isNull { choices("Allowed runtimes", routedRuntimes, rule, "allowedRuntimes") }
        }
    }
    private func choices(_ label: String, _ names: [String], _ rule: Binding<JSON>, _ key: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.callout).foregroundStyle(.secondary)
            ChipFlow(spacing: 12) { ForEach(names, id: \.self) { Toggle($0, isOn: member(rule, key, $0)).toggleStyle(.checkbox) } }
        }.accessibilityElement(children: .contain).accessibilityLabel(label)
    }
}

private struct Subscriptions: View {
    @Binding var accounts: [JSON]
    let summary: [JSON], inUse: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Agents that share one subscription use the same name here, on every computer. Use a made-up name, not an email address or account number.").foregroundStyle(.secondary)
            if !summary.isEmpty { usage }
            ForEach(accounts.indices, id: \.self) { index in
                account(Binding(get: { accounts.indices.contains(index) ? accounts[index] : .null }, set: { if accounts.indices.contains(index) { accounts[index] = $0 } })) { accounts.remove(at: index) }
                Divider()
            }
            Text("Limits count on this computer only. Nexus never falls back to paid use.").font(.caption).foregroundStyle(.secondary)
            Button("Add subscription", systemImage: "plus") {
                accounts.append(["id": .string("account-" + String(requestKey().prefix(8))), "runtime": "claude", "maxConcurrent": 1, "maxTurnsPerHour": nil, "maxTokensPerHour": nil])
            }.disabled(accounts.count >= 24)
        }
    }
    private var usage: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(summary.enumerated()), id: \.offset) { _, account in
                let unreachable = account["unreachablePeers"].strings
                VStack(alignment: .leading, spacing: 3) {
                    Text(account["key"].string ?? "").fontWeight(.medium).lineLimit(1).truncationMode(.middle).help(account["key"].string ?? "")
                    if let limits = accounts.first(where: { account["id"].string == $0["id"].string }) {
                        let turns = account["observedTurns"].int ?? 0, tokens = account["observedTokens"].number ?? 0
                        UseBar(label: "Turns this hour", used: Double(turns), limit: limits["maxTurnsPerHour"].number, value: "\(turns)")
                        UseBar(label: "Tokens this hour", used: tokens, limit: limits["maxTokensPerHour"].number, value: Words.number(tokens))
                    }
                    Text("Tokens this hour \(Int(account["observedTokens"].number ?? 0).formatted()) · Turns \(account["observedTurns"].int ?? 0) · Running \(account["activeRuns"].int ?? 0) · Not reported \(account["unknownUsage"].int ?? 0)")
                        .font(.callout).foregroundStyle(.secondary).monospacedDigit()
                    Text("Seen from: " + Words.plain(account["coverage"].string ?? "") + (unreachable.isEmpty ? "" : " (" + unreachable.joined(separator: ", ") + ")")).font(.callout).foregroundStyle(.secondary)
                    More("By computer") {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(Array(account["contributions"].array.enumerated()), id: \.offset) { _, part in
                                let shot = part["snapshot"]
                                Text("\(part["peer"].string ?? ""): \(part["conflict"].bool == true ? "Conflicting snapshot" : "\(Int(shot["reportedTokens"].number ?? 0).formatted()) tokens")"
                                     + (shot["observedAt"].number.map { " · " + Words.date($0).formatted(date: .omitted, time: .standard) } ?? ""))
                            }
                        }.font(.callout)
                    }
                }.textSelection(.enabled)
            }
        }
    }
    private func account(_ account: Binding<JSON>, remove: @escaping () -> Void) -> some View {
        let name = account.wrappedValue["id"].string ?? "", used = inUse.contains(name)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(name).fontWeight(.semibold).lineLimit(1).truncationMode(.middle)
                Spacer()
                Button("Remove", action: remove).disabled(used).help(used ? "An agent uses this subscription" : "Remove")
            }
            TextField("Name", text: account.text("id")).disabled(used)
            Picker("Runtime", selection: account.text("runtime")) {
                if account.wrappedValue["runtime"].string == "antigravity" { Text("Antigravity (suspended)").tag("antigravity") }
                ForEach(routedRuntimes, id: \.self) { Text($0).tag($0) }
            }.disabled(used)
            TextField("Agents running at once", text: account.number("maxConcurrent"))
            TextField("Turns per hour", text: account.number("maxTurnsPerHour", optional: true), prompt: Text("No limit"))
            TextField("Reported tokens per hour", text: account.number("maxTokensPerHour", optional: true), prompt: Text("No limit"))
        }
    }
}
