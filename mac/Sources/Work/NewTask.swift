// A new task: what, how to know it is done, which agent. The chosen agent is shown before anything starts.
// Native form of monitor-ui/new-task.tsx.
import SwiftUI

private struct TaskDraft: Equatable {
    var goal = "", acceptance = "", kind = "research", target = "", project = "", full = false, known = false, strategy = "priority", role = ""
    var skills: [String] = []
    var hint = "", outbound = false, contextFrom = ""
    var deadline: Date?
    var ready: Bool { !goal.trimmed.isEmpty && !acceptance.trimmed.isEmpty }
    /// The same body the Windows page sends: empty choices are left out.
    var request: [String: JSON] {
        var body: [String: JSON] = ["goal": .string(goal.trimmed), "acceptance": .string(acceptance.trimmed), "kind": .string(kind), "strategy": .string(strategy),
                                    "deadline": .init(deadline.map(wireDate)), "full": .bool(full), "requireKnownQuota": .bool(known), "requiredSkills": .init(skills),
                                    "confirmSemanticUpload": .bool(outbound)]
        for (key, value) in [("project", project.trimmed), ("contextFrom", contextFrom.trimmed), ("target", target), ("role", role), ("semanticHint", hint.trimmed)] where !value.isEmpty { body[key] = .string(value) }
        return body
    }
}
private extension String { var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) } }
private let roleKinds = ["planner": "plan", "developer": "implement", "tester": "test", "reviewer": "review", "docs": "other", "operations": "other"]

/// The answer to "who would do this".
private struct RoutePreview {
    let decision: JSON, context: JSON, prompt: String, key: String
    var chosen: String? { decision["chosen"]["address"].string }
}

struct NewTaskPage: View {
    @Environment(Router.self) private var router
    private let inventory = FleetInventory.feed, jobs = Feeds.jobs
    @Local private var draft = TaskDraft()
    @Local private var route: RoutePreview?
    @Local private var retryKey = ""
    @Local private var asking = false
    @Local private var action = Action()

    var body: some View {
        let options = FleetChoices.suggestions(profiles: inventory.value?.config["profiles"].array ?? [], jobs: jobs.value?.jobs ?? [])
        Form {
            Section("New task") {
                LongField(label: "What should be done", text: $draft.goal, lines: 4, limit: 16000)
                LongField(label: "How to know it is done", text: $draft.acceptance, lines: 3, limit: 4000)
                Picker("Agent", selection: $draft.target) {
                    Text("Choose for me").tag("")
                    ForEach((inventory.value?.agents ?? []).filter { $0.runtime != "antigravity" }.map(\.address), id: \.self) { Text($0).tag($0) }
                }
                Picker("Kind of work", selection: $draft.kind) { ForEach(FleetChoices.kinds, id: \.self) { Text(Words.plain($0)).tag($0) } }
                HintToggle("Full execution", hint: "Lets the agent run commands and change files", isOn: $draft.full)
            }
            Section { More("Options", note: "Project, deadline, skills and how the agent is chosen") { moreOptions(skills: options.skills, projects: options.projects) } }
            if let route { Section { ChosenRoute(route: route) } }
            Section {
                ProblemText(action.failed ? action.note : inventory.error ?? "")
                HStack {
                    Spacer()
                    Button("Cancel") { router.open(.work, "tasks") }.keyboardShortcut(.cancelAction)
                    if let chosen = route?.chosen {
                        Button("Start with " + chosen) { if draft.full { asking = true } else { start() } }.buttonStyle(.borderedProminent).disabled(action.busy).lineLimit(1)
                    } else {
                        Button(action.busy ? "Choosing an agent…" : "Continue", action: check).buttonStyle(.borderedProminent).disabled(action.busy || !draft.ready).keyboardShortcut(.defaultAction)
                    }
                }
            }
        }
        .formStyle(.grouped).frame(maxWidth: 760).frame(maxWidth: .infinity)
        .following(inventory).following(jobs)
        // Any change needs a new route, and a new key, so an edited task is never taken for the old one.
        .onChange(of: draft) { route = nil; retryKey = ""; action.note = "" }
        .confirmationDialog("Start this task with Full execution? The agent can run commands and change files.", isPresented: $asking, titleVisibility: .visible) {
            Button("Start task", action: start)
            Button("Cancel", role: .cancel) {}
        }
    }

    @ViewBuilder private func moreOptions(skills: [String], projects: [String]) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            ChipPicker(label: "Project", selection: Binding(get: { draft.project.isEmpty ? [] : [draft.project] }, set: { draft.project = $0.last ?? ""; draft.contextFrom = "" }),
                       options: projects, addLabel: "Add project")
            Toggle("Deadline", isOn: Binding(get: { draft.deadline != nil }, set: { draft.deadline = $0 ? Date.now.addingTimeInterval(3600) : nil }))
            if let deadline = draft.deadline {
                DatePicker("Due", selection: Binding(get: { deadline }, set: { draft.deadline = $0 })).labelsHidden().accessibilityLabel("Deadline date and time")
            }
            TextField("Continue from task", text: $draft.contextFrom, prompt: Text(draft.project.isEmpty ? "Choose a project first" : "ID of a finished task"))
                .disabled(draft.project.trimmed.isEmpty)
            Picker("Role", selection: Binding(get: { draft.role }, set: { draft.role = $0; if let kind = roleKinds[$0] { draft.kind = kind } })) {
                Text("Any").tag("")
                ForEach(FleetChoices.roles, id: \.self) { Text(Words.plain($0)).tag($0) }
            }
            ChipPicker(label: "Skills needed", selection: $draft.skills, options: skills, addLabel: "Add skill")
            Picker("Prefer", selection: $draft.strategy) {
                Text("Profile priority").tag("priority"); Text("Fastest so far").tag("fastest"); Text("Fewest tokens so far").tag("lowest_tokens")
            }
            HintToggle("Only agents that report their quota", isOn: $draft.known)
            LongField(label: "Public hint for Jev", text: Binding(get: { draft.hint }, set: { if $0 != draft.hint { draft.hint = $0; draft.outbound = false } }), lines: 2, prompt: "Optional. Nothing private.")
            if !draft.hint.trimmed.isEmpty { Toggle("Send this hint and the agents' skills to Jev", isOn: $draft.outbound).toggleStyle(.checkbox) }
        }
    }

    private func check() {
        let key = retryKey.isEmpty ? requestKey() : retryKey
        retryKey = key
        var body = draft.request
        body["idempotencyKey"] = .string(key)
        let asked = draft
        action.run {
            let answer = try await API.post("/api/fleet/preview", .object(body))
            guard asked == draft else { return } // edited while we asked
            route = RoutePreview(decision: answer["decision"], context: answer["context"], prompt: answer["prompt"].string ?? "", key: key)
        }
    }
    private func start() {
        guard let route, let chosen = route.chosen else { return }
        var body = draft.request
        body["target"] = .string(chosen)
        if !route.decision["policyDecision"]["revision"].isNull { body["expectedPolicyRevision"] = route.decision["policyDecision"]["revision"] }
        if !route.context["version"].isNull { body["expectedContextVersion"] = route.context["version"] }
        body["idempotencyKey"] = .string(route.key)
        body["confirm"] = true
        action.run {
            let result = try await API.post("/api/fleet/dispatch", .object(body))
            await Feeds.jobs.refresh()
            router.open(.work, "tasks", result["id"].string ?? "")
        }
    }
}

private struct ChosenRoute: View {
    let route: RoutePreview
    var body: some View {
        let decision = route.decision, chosen = route.chosen
        let others = decision["candidates"].array.filter { $0["address"].string != chosen }
        let semantic = decision["semantic"]
        let facts = [decision["routeReason"].string,
                     chosen != nil ? "about \(Int(decision["estimatedInputTokens"].number ?? 0).formatted()) tokens to read" : nil,
                     chosen != nil ? "stops after \(Int(((decision["chosen"]["timeLimitMs"].number ?? 0) / 60000).rounded())) min" : nil,
                     semantic.isNull ? nil : "Jev: " + (semantic["reason"].string ?? semantic["selected"].string ?? semantic["status"].string ?? "")]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        VStack(alignment: .leading, spacing: 8) {
            Text(chosen.map { $0 + " will do this" } ?? "No agent can take this task").font(.headline).textSelection(.enabled)
            if !facts.isEmpty { Text(facts).foregroundStyle(.secondary).textSelection(.enabled) }
            if !others.isEmpty {
                More(chosen == nil ? "Why not" : "Other agents", note: chosen == nil ? nil : "\(others.count)", open: chosen == nil) {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array(others.enumerated()), id: \.offset) { _, other in
                            Text("\(Text(other["address"].string ?? "").bold()) \(other["eligible"].bool == true ? "could also take it" : other["reasons"].strings.joined(separator: "; "))").textSelection(.enabled)
                        }
                    }
                }
            }
            if !route.prompt.isEmpty {
                More("What the agent will read", note: route.context.isNull ? nil : Words.many(route.context["chars"].int ?? route.context["text"].string?.count ?? 0, "character")) { CodeBlock(text: route.prompt) }
            }
        }
    }
}
