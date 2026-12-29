// A new workflow: steps in order, checked by the service before anything starts. Native form of monitor-ui/new-workflow.tsx.
import SwiftUI

private struct PipelineDraft: Equatable {
    var project = "", requiredJobs = "", repair = false
    var apiRead: Bool?
    var failureLogs: Bool?
    var requireMergeRequest: Bool?
}
private struct StepDraft: Equatable, Identifiable {
    let uid = UUID()
    var id: UUID { uid }
    var name: String
    var kind = "research", goal = "", acceptance = ""
    var dependsOn: [String] = []
    var resources = "", full = false, review = false, strategy = "priority", priority = 50, target = "", resumeFrom = ""
    var requiredSkills: String?
    var ci: PipelineDraft?
    init(_ name: String, kind: String = "research", dependsOn: [String] = [], full: Bool = false) { self.name = name; self.kind = kind; self.dependsOn = dependsOn; self.full = full }
}
/// Lists are typed with commas, so empty parts go before sending.
private func commaList(_ text: String) -> [String] { text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }

private enum StartFrom: String, CaseIterable {
    case one = "One step", plan = "Research and plan", build = "Plan, build and test", team = "Agent team"
    var steps: [StepDraft]? {
        switch self {
        case .one: [StepDraft("research")]
        case .plan: [StepDraft("research"), StepDraft("plan", kind: "plan", dependsOn: ["research"])]
        case .build: [StepDraft("plan", kind: "plan"), StepDraft("implement", kind: "implement", dependsOn: ["plan"], full: true), StepDraft("test", kind: "test", dependsOn: ["implement"])]
        case .team: nil
        }
    }
}
private struct WorkflowPlan: Equatable {
    var title = "", project = ""
    var deadline = Date.now.addingTimeInterval(3600)
    var parallel = "2", tokens = "", added = "0", fullChildren = false, preapprove = false
    var steps = [StepDraft("research")]
    var repairs: Bool { (Int(added) ?? 0) > 0 }
    var ready: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && steps.allSatisfy { !$0.goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !$0.acceptance.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }
    var request: [String: JSON] {
        var body: [String: JSON] = ["title": .string(title), "deadline": .string(wireDate(deadline)), "maxParallel": .init(Int(parallel) ?? 0),
                                    "maxTokens": tokens.isEmpty ? .null : .init(Int(tokens) ?? 0), "maxAddedSteps": .init(Int(added) ?? 0),
                                    "allowFullChildren": .bool(fullChildren), "preapproveFull": .bool(preapprove), "steps": .array(steps.map(Self.wire))]
        let name = project.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty { body["project"] = .string(name) }
        return body
    }
    private static func wire(_ step: StepDraft) -> JSON {
        var body: [String: JSON] = ["id": .string(step.name), "kind": .string(step.kind), "goal": .string(step.goal), "acceptance": .string(step.acceptance), "dependsOn": .init(step.dependsOn),
                                    "resources": .init(commaList(step.resources)), "full": .bool(step.full), "review": .bool(step.review), "strategy": .string(step.strategy), "priority": .init(step.priority)]
        if let skills = step.requiredSkills { body["requiredSkills"] = .init(commaList(skills)) }
        if !step.target.isEmpty { body["target"] = .string(step.target) }
        if !step.resumeFrom.isEmpty { body["resumeFrom"] = .string(step.resumeFrom) }
        if let ci = step.ci {
            var pipeline: [String: JSON] = ["project": .string(ci.project), "requiredJobs": .init(commaList(ci.requiredJobs)), "repair": .bool(ci.repair)]
            for (key, value) in [("apiRead", ci.apiRead), ("failureLogs", ci.failureLogs), ("requireMergeRequest", ci.requireMergeRequest)] { if let value { pipeline[key] = .bool(value) } }
            body["ci"] = .object(pipeline)
        }
        return .object(body)
    }
}
private struct PlanCheck { let order: [String], approval: [String], review: [String] }

struct NewWorkflowPage: View {
    @Environment(Router.self) private var router
    @Local private var from = StartFrom.one
    @Local private var plan = WorkflowPlan()
    @Local private var checked: PlanCheck?
    @Local private var key = ""
    @Local private var action = Action()

    var body: some View {
        Form {
            Section("New workflow") {
                Picker("Start from", selection: Binding(get: { from }, set: { from = $0; if let steps = $0.steps { plan.steps = steps } })) {
                    ForEach(StartFrom.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }.pickerStyle(.segmented).labelsHidden()
            }
            if from == .team {
                TeamForm(cancel: cancel, done: open)
            } else {
                Section {
                    TextField("Name", text: $plan.title)
                    DatePicker("Deadline", selection: $plan.deadline)
                }
                ForEach(Array(plan.steps.enumerated()), id: \.element.uid) { index, step in
                    StepForm(step: binding(step.uid), number: index + 1, others: plan.steps.filter { $0.uid != step.uid }, canRepair: plan.repairs,
                             remove: plan.steps.count > 1 ? { remove(step.uid) } : nil)
                }
                Section {
                    Button("Add a step", systemImage: "plus") {
                        plan.steps.append(StepDraft("step-\(plan.steps.count + 1)", dependsOn: [plan.steps.last?.name ?? ""]))
                    }.disabled(plan.steps.count >= 16)
                }
                Section { More("Options", note: "Project, limits and approval") { options } }
                Section {
                    ProblemText(action.failed ? action.note : "")
                    if let checked { result(checked) }
                    HStack {
                        Spacer()
                        Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                        if checked != nil {
                            Button("Start workflow", action: submit).buttonStyle(.borderedProminent).disabled(action.busy)
                        } else {
                            Button("Continue", action: check).buttonStyle(.borderedProminent).disabled(action.busy || !plan.ready)
                        }
                    }
                }
            }
        }
        .formStyle(.grouped).frame(maxWidth: 760).frame(maxWidth: .infinity)
        .onChange(of: plan) { checked = nil; key = ""; action.note = "" }
    }
    private func cancel() { router.open(.work, "workflows") }
    private func open(_ id: String) { router.open(.work, "workflows", id) }

    /// Renaming a step keeps the steps that wait for it pointed at it.
    private func binding(_ uid: UUID) -> Binding<StepDraft> {
        Binding(get: { plan.steps.first { $0.uid == uid } ?? StepDraft("") }, set: { next in
            guard let at = plan.steps.firstIndex(where: { $0.uid == uid }) else { return }
            let old = plan.steps[at].name
            plan.steps[at] = next
            if next.name != old { for i in plan.steps.indices where i != at { plan.steps[i].dependsOn = plan.steps[i].dependsOn.map { $0 == old ? next.name : $0 } } }
        })
    }
    private func remove(_ uid: UUID) {
        guard let gone = plan.steps.first(where: { $0.uid == uid })?.name else { return }
        plan.steps.removeAll { $0.uid == uid }
        for i in plan.steps.indices { plan.steps[i].dependsOn.removeAll { $0 == gone } }
    }

    @ViewBuilder private var options: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Project", text: $plan.project)
            TextField("Steps at once", text: digits($plan.parallel))
            TextField("Token limit", text: digits($plan.tokens), prompt: Text("No limit"))
            TextField("Steps agents may add", text: digits($plan.added))
            if plan.repairs { HintToggle("Added steps may use Full execution", isOn: $plan.fullChildren) }
            if plan.steps.contains(where: \.full) { HintToggle("Approve the Full steps now", hint: "Otherwise each one waits for your approval", isOn: $plan.preapprove) }
        }
    }
    private func digits(_ value: Binding<String>) -> Binding<String> { Binding(get: { value.wrappedValue }, set: { value.wrappedValue = String($0.filter(\.isNumber).prefix(12)) }) }

    private func result(_ check: PlanCheck) -> some View {
        let waits = [check.approval.isEmpty ? nil : "Waits for your approval: " + check.approval.joined(separator: ", "),
                     check.review.isEmpty ? nil : "Waits for your review: " + check.review.joined(separator: ", ")].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 4) {
            Text(check.order.map(Words.plain).joined(separator: ", then ")).font(.headline)
            if !waits.isEmpty { Text(waits.joined(separator: " · ")).foregroundStyle(.secondary) }
        }.textSelection(.enabled)
    }
    private func check() {
        let requestKeyValue = key.isEmpty ? requestKey() : key, asked = plan
        key = requestKeyValue
        action.run {
            let answer = try await API.post("/api/workflows/preview", .object(asked.request))
            guard asked == plan else { return }
            checked = PlanCheck(order: answer["spec"]["order"].strings, approval: answer["approvalSteps"].strings, review: answer["reviewSteps"].strings)
        }
    }
    private func submit() {
        var body = plan.request
        body["idempotencyKey"] = .string(key)
        body["confirm"] = true
        action.run {
            let answer = try await API.post("/api/workflows/submit", .object(body))
            await Feeds.workflows.refresh()
            open(answer["id"].string ?? "")
        }
    }
}

private struct StepForm: View {
    @Binding var step: StepDraft
    let number: Int, others: [StepDraft], canRepair: Bool, remove: (() -> Void)?

    var body: some View {
        let resumable = others.filter { step.dependsOn.contains($0.name) && !$0.full }
        Section {
            LongField(label: "What should be done", text: $step.goal, lines: 2)
            LongField(label: "How to know it is done", text: $step.acceptance, lines: 2)
            TextField("Name", text: $step.name)
            Picker("Kind of work", selection: $step.kind) { ForEach(["research", "plan", "implement", "test", "review", "chat", "other"], id: \.self) { Text(Words.plain($0)).tag($0) } }
            if !others.isEmpty { ChipPicker(label: "Starts after", selection: $step.dependsOn, options: others.map(\.name)) }
            More("Step options") { options(resumable: resumable) }
        } header: {
            HStack { Text("Step \(number)"); Spacer(); if let remove { Button("Remove", action: remove).buttonStyle(.borderless).accessibilityLabel("Remove step \(number)") } }
        }
    }
    private func options(resumable: [StepDraft]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HintToggle("Full execution", hint: "Lets the agent run commands and change files", isOn: Binding(get: { step.full }, set: { step.full = $0; if $0 { step.resumeFrom = "" } }))
            HintToggle("Wait for my review before the next step", isOn: Binding(get: { step.review || step.ci?.requireMergeRequest == true }, set: { step.review = $0 }))
                .disabled(step.ci?.requireMergeRequest == true)
            TextField("Agent", text: $step.target, prompt: Text("Choose for me, or computer/agent"))
            Picker("Prefer", selection: $step.strategy) { Text("Profile priority").tag("priority"); Text("Fastest so far").tag("fastest"); Text("Fewest tokens so far").tag("lowest_tokens") }
            TextField("Skills needed", text: Binding(get: { step.requiredSkills ?? "" }, set: { step.requiredSkills = $0 }), prompt: Text("Separated by commas"))
            TextField("Reserves", text: $step.resources, prompt: Text("repo:project, db:test"))
            if !resumable.isEmpty, !step.full {
                Picker("Continue the session of", selection: $step.resumeFrom) {
                    Text("Nobody, start new").tag("")
                    ForEach(resumable) { Text($0.name).tag($0.name) }
                }
            }
            HintToggle("Needs a passed GitLab pipeline", isOn: Binding(get: { step.ci != nil }, set: { step.ci = $0 ? PipelineDraft() : nil }))
            if step.ci != nil { pipeline(Binding(get: { step.ci ?? PipelineDraft() }, set: { step.ci = $0 })) }
        }
    }
    private func pipeline(_ ci: Binding<PipelineDraft>) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("GitLab project", text: ci.project, prompt: Text("group/project"))
            TextField("Jobs that must pass", text: ci.requiredJobs, prompt: Text("Separated by commas"))
            HintToggle("Needs an open merge request", isOn: flag(ci.requireMergeRequest))
            if canRepair { HintToggle("Let an agent repair one failure", isOn: ci.repair) }
            HintToggle("Ask GitLab when a result is missing", isOn: Binding(get: { ci.wrappedValue.apiRead == true }, set: { ci.wrappedValue.apiRead = $0; ci.wrappedValue.failureLogs = false }))
            if ci.wrappedValue.apiRead == true { HintToggle("Give the next step short failure logs", isOn: flag(ci.failureLogs)) }
        }
    }
    private func flag(_ value: Binding<Bool?>) -> Binding<Bool> { Binding(get: { value.wrappedValue == true }, set: { value.wrappedValue = $0 }) }
}
