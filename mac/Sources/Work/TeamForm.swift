// An agent team, inside New workflow: one goal for each role of a known team. From monitor-ui/fleet-knowledge.tsx (TeamControls).
import SwiftUI

private struct TeamTask: Equatable { var goal = "", acceptance = "", full = false, resources = "" }
private struct TeamDraft: Equatable {
    var template = "delivery", title = "", project = "", minutes = "60"
    var tasks: [String: TeamTask] = [:]
}

struct TeamForm: View {
    let cancel: () -> Void, done: (String) -> Void
    @Local private var catalog = JSON.null
    @Local private var draft = TeamDraft()
    @Local private var key = ""
    @Local private var deadline = ""
    @Local private var order: [String] = []
    @Local private var action = Action()

    private var slots: [JSON] { catalog["templates"][draft.template].array }
    /// The service lists teams in this order; JSON objects do not keep it.
    private var teams: [String] {
        let known = ["delivery", "diagnose", "documentation"], offered = catalog["templates"].object.keys
        return known.filter(offered.contains) + offered.filter { !known.contains($0) }.sorted()
    }
    private var ready: Bool { !draft.title.isEmpty && !slots.isEmpty && slots.allSatisfy { let t = draft.tasks[$0["id"].string ?? ""]; return t?.goal.isEmpty == false && t?.acceptance.isEmpty == false } }

    var body: some View {
        Section {
            if teams.isEmpty { Text(action.failed ? "" : "Loading…").foregroundStyle(.secondary) }
            else {
                Picker("Team", selection: Binding(get: { draft.template }, set: { draft.template = $0; draft.tasks = [:] })) { ForEach(teams, id: \.self) { Text(Words.plain($0)).tag($0) } }.pickerStyle(.segmented)
            }
            TextField("Name", text: $draft.title)
            TextField("Project", text: $draft.project, prompt: Text("Optional"))
            TextField("Time limit in minutes", text: Binding(get: { draft.minutes }, set: { draft.minutes = String($0.filter(\.isNumber).prefix(6)) }))
        }
        ForEach(Array(slots.enumerated()), id: \.offset) { _, slot in role(slot) }
        Section {
            ProblemText(action.failed ? action.note : "")
            if !order.isEmpty { Text(order.map(Words.plain).joined(separator: ", then ")).font(.headline).textSelection(.enabled) }
            HStack {
                Spacer()
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                if !key.isEmpty { Button("Start team", action: start).buttonStyle(.borderedProminent).disabled(action.busy) }
                else { Button("Continue", action: check).buttonStyle(.borderedProminent).disabled(action.busy || !ready) }
            }
        }
        .onChange(of: draft) { key = ""; order = [] }
        .task {
            action.run { catalog = try await API.get("/api/fleet/teams", as: JSON.self) }
        }
    }
    private func role(_ slot: JSON) -> some View {
        let id = slot["id"].string ?? "", name = slot["role"].string ?? "", after = slot["dependsOn"].strings
        let task = Binding(get: { draft.tasks[id] ?? TeamTask() }, set: { draft.tasks[id] = $0 })
        let about = (catalog["roles"][name]["description"].string ?? "") + (after.isEmpty ? "" : ". Starts after " + after.joined(separator: ", "))
        return Section {
            LongField(label: "What should be done", text: task.goal, lines: 2)
            LongField(label: "How to know it is done", text: task.acceptance, lines: 2)
            HintToggle("Full execution", hint: "Lets the agent run commands and change files", isOn: task.full)
            if task.wrappedValue.full { TextField("Reserves", text: task.resources, prompt: Text("repo:project")) }
        } header: {
            VStack(alignment: .leading, spacing: 2) { Text(Words.plain(name)); Text(about).font(.caption).foregroundStyle(.secondary) }
        }
    }
    private func request(_ deadline: String, _ key: String) -> JSON {
        var tasks: [String: JSON] = [:]
        for slot in slots {
            let id = slot["id"].string ?? "", task = draft.tasks[id] ?? TeamTask()
            let resources = task.resources.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            tasks[id] = ["goal": .string(task.goal), "acceptance": .string(task.acceptance), "full": .bool(task.full), "resources": .init(resources), "review": false]
        }
        var body: [String: JSON] = ["template": .string(draft.template), "title": .string(draft.title), "deadline": .string(deadline), "idempotencyKey": .string(key), "tasks": .object(tasks), "confirm": true]
        let project = draft.project.trimmingCharacters(in: .whitespacesAndNewlines)
        if !project.isEmpty { body["project"] = .string(project) }
        return .object(body)
    }
    private func check() {
        let newKey = requestKey(), asked = draft
        let end = Date.now.addingTimeInterval(Double(Int(draft.minutes) ?? 0) * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        action.run {
            let answer = try await API.post("/api/fleet/team/preview", request(end, newKey))
            guard asked == draft else { return }
            deadline = end; key = newKey; order = answer["spec"]["order"].strings
        }
    }
    private func start() {
        let body = request(deadline, key)
        action.run {
            let answer = try await API.post("/api/fleet/team/submit", body)
            await Feeds.workflows.refresh()
            done(answer["id"].string ?? "")
        }
    }
}
