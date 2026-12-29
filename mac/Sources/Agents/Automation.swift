// Automations start an agent on a schedule or when a GitLab issue gets a label. Native form of monitor-ui/fleet-triggers.tsx.
import SwiftUI

struct AutomationRule: Identifiable { let uid = UUID(); var json: JSON; var id: UUID { uid } }

private let automationModes = [("disabled", "Off", "Starts nothing"), ("shadow", "Test", "Shows what would run, without running it"), ("active", "Live", "Starts agents")]
private let weekDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
private let localZone = TimeZone.current.identifier

struct CronTime {
    enum Frequency: String, CaseIterable { case hourly = "Hourly", daily = "Daily", weekdays = "Weekdays", weekly = "Weekly", custom = "Custom" }
    var freq = Frequency.custom, h = 9, m = 0, d = 1
    static func parse(_ cron: String) -> CronTime {
        guard let parts = cron.trimmingCharacters(in: .whitespaces).wholeMatch(of: /(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-6])/), let minute = Int(parts.1) else { return CronTime() }
        let anyHour = parts.2 == "*", hour = anyHour ? 9 : Int(parts.2) ?? 9, day = String(parts.3)
        if anyHour, day == "*" { return CronTime(freq: .hourly, h: hour, m: minute) }
        if day == "*" { return CronTime(freq: .daily, h: hour, m: minute) }
        if day == "1-5" { return CronTime(freq: .weekdays, h: hour, m: minute) }
        return CronTime(freq: .weekly, h: hour, m: minute, d: Int(day) ?? 1)
    }
    var cron: String { freq == .hourly ? "\(m) * * * *" : "\(m) \(h) * * \(freq == .daily ? "*" : freq == .weekdays ? "1-5" : "\(d)")" }
}
private func pad(_ n: Int) -> String { String(format: "%02d", n) }
private func describeWhen(_ rule: JSON) -> String {
    guard rule["type"].string == "schedule" else {
        let label = rule["label"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "…", project = rule["gitlabProject"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "the project"
        return "When an issue with label \(label) appears in \(project)"
    }
    let w = CronTime.parse(rule["cron"].string ?? ""), at = "\(pad(w.h)):\(pad(w.m))"
    let text = switch w.freq {
    case .hourly: "Every hour at minute \(pad(w.m))"
    case .daily: "Every day at \(at)"
    case .weekdays: "Weekdays at \(at)"
    case .weekly: "Every \(weekDays[w.d]) at \(at)"
    case .custom: "Cron \(rule["cron"].string ?? "")"
    }
    let zone = rule["timezone"].string ?? ""
    return text + (zone.isEmpty || zone == localZone ? "" : " (\(zone))")
}
func ruleName(_ rule: JSON) -> String {
    if let first = rule["goal"].string?.split(separator: "\n", omittingEmptySubsequences: false).first, !first.isEmpty { return String(first) }
    return rule["type"].string == "schedule" ? "New schedule" : "GitLab issues with " + (rule["label"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "a label")
}

private enum AutomationTemplate: CaseIterable {
    case daily, weekly, hourly, issues
    var name: String { switch self { case .daily: "Daily check"; case .weekly: "Weekly review"; case .hourly: "Hourly watch"; case .issues: "GitLab issues" } }
    var note: String { switch self { case .daily: "Every day at 09:00"; case .weekly: "Every Monday at 09:00"; case .hourly: "Every hour"; case .issues: "When an issue gets a label" } }
    var symbol: String { switch self { case .daily, .weekly: "calendar.badge.clock"; case .hourly: "timer"; case .issues: "arrow.triangle.pull" } }
    func rule(target: String) -> JSON {
        var rule: [String: JSON] = ["id": .string("trigger-" + String(requestKey().prefix(8))), "type": self == .issues ? "gitlab-issue" : "schedule", "mode": self == .issues ? "shadow" : "disabled",
                                    "goal": "", "acceptance": "", "kind": "research", "target": .string(target), "project": .null, "full": false, "maxPerDay": 4, "deadlineMinutes": 60]
        if self == .issues {
            rule["gitlabProject"] = ""; rule["label"] = "nexus:auto"; rule["factorySource"] = ["project": "", "ref": "", "file": ".nexus/factory.json"]
        } else {
            rule["cron"] = .string(self == .daily ? "0 9 * * *" : self == .weekly ? "0 9 * * 1" : "0 * * * *"); rule["timezone"] = .string(localZone)
            rule["kind"] = self == .weekly ? "review" : self == .hourly ? "test" : "research"
            if self == .hourly { rule["maxPerDay"] = 24 }
        }
        return .object(rule)
    }
}

struct AutomationPage: View {
    let agents: [String]
    private let feed = Feed<JSON>.at("/api/fleet/triggers", every: .seconds(5))
    @Local private var rules: [AutomationRule] = []
    @Local private var revision = JSON.null
    @Local private var dirty = false
    @Local private var loaded = false
    @Local private var opened: UUID?
    @Local private var loadError = ""
    @Local private var asking = false
    @Local private var action = Action()

    var body: some View {
        let runs = feed.value?["runs"].array ?? []
        Form {
            let problem = action.failed ? action.note : loadError.isEmpty ? feed.error ?? "" : loadError
            if !problem.isEmpty { Section { ProblemText(problem) } }
            if let view = feed.value, !view["eventGap"].isNull {
                Section { Text("Some older GitLab events are gone, so issues from before then may have been missed.").foregroundStyle(Color.warningText) }
            }
            if !rules.isEmpty || !runs.isEmpty {
                Section { AutomationStrip(rules: rules, runs: runs, openRule: { opened = $0 }) }
            }
            if !rules.isEmpty {
                Section {
                    ForEach(rules) { rule in
                        More(ruleName(rule.json), note: (automationModes.first { $0.0 == rule.json["mode"].string }?.1 ?? "") + " · " + describeWhen(rule.json), open: rule.uid == opened) {
                            RuleForm(rule: binding(rule.uid), agents: agents) { rules.removeAll { $0.uid == rule.uid }; dirty = true }
                        }.id("\(rule.uid)-\(rule.uid == opened)")
                    }
                }
            }
            if rules.isEmpty, loaded { Section { Empty("No automations yet. One can start an agent on a schedule or when a GitLab issue gets a label.", symbol: "calendar.badge.clock") } }
            if !loaded, problem.isEmpty { Section { Empty("Loading…") } }
            if !rules.isEmpty || !runs.isEmpty {
                Section("Recent runs") {
                    if runs.isEmpty { Text("Nothing has run yet.").foregroundStyle(.secondary) }
                    ForEach(Array(runs.enumerated()), id: \.offset) { _, run in RecentRun(run: run, name: name(run["rule"].string)) }
                }
            }
        }
        .formStyle(.grouped)
        .following(feed)
        .task { await load() }
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if dirty {
                    Button("Discard") { Task { await load() } }.disabled(action.busy)
                    Button(action.busy ? "Saving…" : "Save changes") { if rules.contains(where: { $0.json["mode"].string == "active" }) { asking = true } else { save() } }
                        .buttonStyle(.borderedProminent).disabled(!loaded || action.busy).keyboardShortcut("s")
                }
                Menu {
                    ForEach(AutomationTemplate.allCases, id: \.self) { template in
                        Button { add(template) } label: { Label("\(template.name): \(template.note)", systemImage: template.symbol) }
                    }
                } label: { Label("New automation", systemImage: "plus") }.help("New automation").disabled(!loaded)
            }
        }
        .confirmationDialog("Save? Live automations start agents without asking you again.", isPresented: $asking, titleVisibility: .visible) {
            Button("Save", action: save)
            Button("Cancel", role: .cancel) {}
        }
    }

    private func name(_ id: String?) -> String { rules.first { $0.json["id"].string == id }.map { ruleName($0.json) } ?? "Removed automation" }
    private func binding(_ uid: UUID) -> Binding<JSON> {
        Binding(get: { rules.first { $0.uid == uid }?.json ?? .null }, set: { next in
            guard let at = rules.firstIndex(where: { $0.uid == uid }), rules[at].json != next else { return }
            rules[at].json = next; dirty = true
        })
    }
    private func add(_ template: AutomationTemplate) {
        let rule = AutomationRule(json: template.rule(target: agents.first ?? ""))
        rules.append(rule); opened = rule.uid; dirty = true
    }
    /// Reads the saved rules and drops unsaved changes.
    private func load() async {
        do {
            let view = try await API.get("/api/fleet/triggers", as: JSON.self)
            rules = view["rules"].array.map { AutomationRule(json: $0) }
            revision = view["revision"]; dirty = false; loaded = true; loadError = ""; action.note = ""
            await feed.refresh()
        } catch { loadError = error.localizedDescription }
    }
    private func save() {
        let body: JSON = ["revision": revision, "rules": .array(rules.map(\.json))]
        action.run {
            try await API.post("/api/fleet/triggers/config", body)
            await load()
        }
    }
}

private struct RecentRun: View {
    let run: JSON, name: String
    @Environment(Router.self) private var router
    var body: some View {
        let state = run["state"].string ?? "", shown = run["jobState"].string ?? state
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                if let job = run["jobId"].string { Button(name) { router.open(.work, "tasks", job) }.buttonStyle(.link).lineLimit(1) } else { Text(name).lineLimit(1) }
                if let project = run["event"]["project"].string { Text("\(project) #\(run["event"]["iid"].int ?? 0)").foregroundStyle(.secondary).lineLimit(1) }
                Spacer(minLength: 8)
                StateLabel(shown, label: state == "shadow" ? "Tested" : Words.plain(shown))
                Text(run["createdAt"].number.map(Words.time) ?? "").font(.callout).monospacedDigit().foregroundStyle(.secondary).fixedSize()
            }
            if !result.isEmpty { Text(result).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
        }
    }
    private var result: String {
        let shadow = run["shadow"]
        let test = shadow.isNull ? nil : (shadow["eligible"].bool == true ? "Would run on " + (shadow["chosen"].string ?? "an agent") : "No agent could take it") + (shadow["reason"].string.map { ": " + $0 } ?? "")
        return [test, run["reportState"].string.map { "Report " + Words.plain($0).lowercased() }, run["disposition"].string.map(Words.plain), run["reportError"].string ?? run["reason"].string]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

private struct RuleForm: View {
    @Binding var rule: JSON
    let agents: [String]
    let remove: () -> Void
    @Local private var custom = false

    private var locked: Bool { !rule["factorySource"].isNull }
    private var schedule: Bool { rule["type"].string == "schedule" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("Mode", selection: $rule.text("mode")) { ForEach(automationModes, id: \.0) { Text($0.1).tag($0.0) } }.pickerStyle(.segmented)
            Text(automationModes.first { $0.0 == rule["mode"].string }?.2 ?? "").font(.caption).foregroundStyle(.secondary)
            if !locked {
                LongField(label: "What should be done", text: $rule.text("goal"), lines: 3)
                LongField(label: "How to know it is done", text: $rule.text("acceptance"), lines: 2)
            }
            if schedule { scheduleFields } else { issueFields }
            if locked { factoryNote }
            basics
            HintToggle("Full execution", hint: "Lets the agent run commands and change files", isOn: $rule.flag("full")).disabled(locked)
            More("Name and project") {
                VStack(alignment: .leading, spacing: 8) {
                    TextField("Name in the records", text: $rule.text("id"))
                    TextField("Project", text: $rule.text("project", emptyIsNull: true)).disabled(locked)
                }
            }
            Button("Remove this automation", role: .destructive, action: remove)
        }.padding(.vertical, 4)
    }

    @ViewBuilder private var scheduleFields: some View {
        let w = CronTime.parse(rule["cron"].string ?? ""), freq = custom ? CronTime.Frequency.custom : w.freq
        Picker("Repeat", selection: Binding(get: { freq }, set: { next in
            custom = next == .custom
            if next != .custom { var changed = w; changed.freq = next; rule[field: "cron"] = .string(changed.cron) }
        })) { ForEach(CronTime.Frequency.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.pickerStyle(.segmented)
        if freq == .hourly {
            Picker("At minute", selection: cron(w, \.m)) { ForEach(Array(Set([0, 15, 30, 45, w.m])).sorted(), id: \.self) { Text(pad($0)).tag($0) } }
        } else if freq != .custom {
            DatePicker("At time", selection: Binding(get: { Calendar.current.date(bySettingHour: w.h, minute: w.m, second: 0, of: .now) ?? .now }, set: {
                var changed = w
                changed.h = Calendar.current.component(.hour, from: $0); changed.m = Calendar.current.component(.minute, from: $0)
                rule[field: "cron"] = .string(changed.cron)
            }), displayedComponents: .hourAndMinute)
        }
        if freq == .weekly {
            Picker("Day", selection: cron(w, \.d)) { ForEach(0..<7, id: \.self) { Text(weekDays[$0]).tag($0) } }.pickerStyle(.segmented).accessibilityLabel("Day of week")
        }
        if freq == .custom { TextField("Cron: minute, hour, day, month, weekday", text: $rule.text("cron")) }
        let zones = [rule["timezone"].string ?? localZone, localZone, "UTC", "Asia/Kolkata"].reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        Picker("Timezone", selection: Binding(get: { rule["timezone"].string ?? localZone }, set: { rule[field: "timezone"] = .string($0) })) { ForEach(zones, id: \.self) { Text($0).tag($0) } }
    }
    private func cron(_ w: CronTime, _ part: WritableKeyPath<CronTime, Int>) -> Binding<Int> {
        Binding(get: { w[keyPath: part] }, set: { var changed = w; changed[keyPath: part] = $0; rule[field: "cron"] = .string(changed.cron) })
    }

    /// Changing where the rules come from drops the rules read before.
    private func source(_ key: String, _ value: String) {
        var source = rule["factorySource"].isNull ? ["project": .string(rule["gitlabProject"].string ?? ""), "ref": "", "file": ".nexus/factory.json"] : rule["factorySource"]
        source[field: key] = .string(value)
        rule[field: "factorySource"] = source
        rule[field: "factory"] = nil
        if key == "project" { rule[field: "gitlabProject"] = .string(value) }
    }
    @ViewBuilder private var issueFields: some View {
        TextField("GitLab project", text: Binding(get: { rule["gitlabProject"].string ?? "" }, set: { if locked { source("project", $0) } else { rule[field: "gitlabProject"] = .string($0) } }), prompt: Text("group/project"))
        TextField("Issue label", text: $rule.text("label")).disabled(locked)
        if locked {
            TextField("Commit of the rules", text: Binding(get: { rule["factorySource"]["ref"].string ?? "" }, set: { source("ref", $0) }), prompt: Text("40-character commit SHA"))
            TextField("Rules file", text: Binding(get: { rule["factorySource"]["file"].string ?? "" }, set: { source("file", $0) }))
        } else {
            Button("Read the rules from the project") {
                rule[field: "factorySource"] = ["project": .string(rule["gitlabProject"].string ?? ""), "ref": "", "file": ".nexus/factory.json"]
                rule[field: "mode"] = "shadow"
            }
        }
    }
    @ViewBuilder private var factoryNote: some View {
        let factory = rule["factory"]
        if factory.isNull {
            Text("Save in Test mode to load the rules. This computer needs GitLab access.").foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text("Instructions: " + (factory["instructionsFile"].string ?? ""))
                Text("Labels: \(factory["doingLabel"].string ?? "") while working, \(factory["handbackLabel"].string ?? "") when handed back")
                Text(factory["closeOnSuccess"].bool == true ? "Closes the issue when the agent reports it complete" : "Hands the issue back for review")
                ForEach(Array(factory["evaluations"].strings.enumerated()), id: \.offset) { Text("\($0 + 1). \($1)") }
            }.font(.callout).textSelection(.enabled)
        }
    }
    private var basics: some View {
        let target = rule["target"].string ?? "", kind = rule["kind"].string ?? "research"
        let minutes = rule["deadlineMinutes"].int ?? 60, runs = rule["maxPerDay"].int ?? 4
        var limits: [(Int, String)] = [(15, "15 min"), (30, "30 min"), (60, "1 hour"), (120, "2 hours"), (240, "4 hours"), (1440, "1 day")]
        if !limits.contains(where: { $0.0 == minutes }) { limits.append((minutes, "\(minutes) min")) }
        limits.sort { $0.0 < $1.0 }
        let kinds = ["research", "plan", "implement", "test", "review", "other"]
        return Group {
            Picker("Agent", selection: $rule.text("target")) {
                if target.isEmpty { Text("Choose an agent").tag("") }
                ForEach(([target] + agents).filter { !$0.isEmpty }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }, id: \.self) { Text($0).tag($0) }
            }
            Picker("Kind of work", selection: $rule.text("kind")) { ForEach(kinds.contains(kind) ? kinds : kinds + [kind], id: \.self) { Text(Words.plain($0)).tag($0) } }
            Picker("Time limit", selection: Binding(get: { minutes }, set: { rule[field: "deadlineMinutes"] = .init($0) })) { ForEach(limits, id: \.0) { Text($0.1).tag($0.0) } }
            Picker("Most runs per day", selection: Binding(get: { runs }, set: { rule[field: "maxPerDay"] = .init($0) })) { ForEach(Array(Set([1, 2, 4, 8, 24, runs])).sorted(), id: \.self) { Text("\($0)").tag($0) } }
        }.disabled(locked)
    }
}
