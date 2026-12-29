// One workflow: its steps with the decisions that wait, and the controls that pause or cancel it.
import SwiftUI

struct WorkflowDetail: View {
    let flow: FlowRecord
    let feed: Feed<FlowRecords>
    /// The step to bring into view, for example the one picked in the graph.
    var focus: String?
    let close: () -> Void
    @Local private var action = Action()
    @Local private var askingCancel = false

    var body: some View {
        ScrollViewReader { scroll in
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DetailHead(title: flow.title, close: close) {
                    Text(FlowRecord.stateText(flow.state) + (flow.due.isEmpty ? "" : " · due " + flow.due)).font(.callout).foregroundStyle(.secondary)
                }
                if !flow.over { Button(flow.paused == true ? "Resume" : "Pause") { control(flow.paused == true ? "resume" : "pause") }.disabled(action.busy) }
                ActionNote(action: action)
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(flow.all) { step in
                        WorkflowStepRow(step: step, flow: flow, busy: action.busy, control: control).id(step.id)
                        Divider()
                    }
                }.accessibilityElement(children: .contain).accessibilityLabel("Steps")
                More("More about this workflow") { about }
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }
        .onChange(of: focus, initial: true) { if let focus { scroll.scrollTo(focus, anchor: .top) } }
        }
        .confirmationDialog("Cancel the steps that have not started? Running steps go on.", isPresented: $askingCancel, titleVisibility: .visible) {
            Button("Cancel remaining steps", role: .destructive) { control("cancel") }
            Button("Keep them", role: .cancel) {}
        }
    }

    private var about: some View {
        VStack(alignment: .leading, spacing: 8) {
            let unknown = Int(flow.usage?.unknown ?? 0)
            Text("Up to \(flow.maxParallel ?? 1) steps at once. \(Int(flow.usage?.reported ?? 0).formatted()) tokens reported\(unknown > 0 ? "; \(unknown) steps did not report any" : "")."
                 + ((flow.maxAddedSteps ?? 0) > 0 ? " Agents added \(flow.addedCount ?? 0) of \(flow.maxAddedSteps ?? 0) allowed steps." : "")).textSelection(.enabled)
            if !flow.over {
                ChipFlow {
                    Button("Stop after the current steps") { control("stop_after_step") }.disabled(action.busy || flow.paused == true)
                    Button("Cancel the remaining steps") { askingCancel = true }.disabled(action.busy)
                }
            }
        }
    }
    private func control(_ name: String, step: String? = nil, evidence: String = "", sent: @escaping @MainActor () -> Void = {}) {
        var body: [String: JSON] = ["action": .string(name), "evidence": .string(evidence), "revision": .init(flow.revision ?? 0), "confirm": true]
        if let step { body["step"] = .string(step) }
        action.run {
            try await API.post("/api/workflows/control/" + API.part(flow.id), .object(body))
            sent()
            await feed.refresh()
        }
    }
    private func control(_ name: String) { control(name, step: nil) }
}

typealias StepControl = (String, String?, String, @escaping @MainActor () -> Void) -> Void

private struct WorkflowStepRow: View {
    let step: FlowStepRecord, flow: FlowRecord, busy: Bool, control: StepControl
    @Environment(Router.self) private var router
    @Local private var guiding = false
    @Local private var text = ""
    @Local private var asking = false

    private static let choices = ["approval": [("approve", "Approve"), ("reject", "Reject")], "review": [("accept", "Accept"), ("reject", "Reject")], "uncertain": [("resolve", "Record as failed")]]
    private var canGuide: Bool {
        let canAdd = (flow.maxAddedSteps ?? 0) > 0 && (flow.addedCount ?? 0) < (flow.maxAddedSteps ?? 0)
        return flow.cancelRequested != true && (["pending", "waiting", "approval"].contains(step.state) || canAdd)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(Words.plain(step.id)).fontWeight(.semibold).lineLimit(1).truncationMode(.middle).help(step.id)
                Spacer(minLength: 8)
                StateLabel(step.state, label: FlowRecord.stateText(step.state))
            }
            if let goal = step.goal { Text(goal).textSelection(.enabled) }
            if let note = step.note, !note.isEmpty { Text(note).foregroundStyle(.secondary).textSelection(.enabled) }
            decision
            More("Details") { details }
        }
        .padding(.vertical, 10)
        .confirmationDialog("Cancel this step when its current turn ends?", isPresented: $asking, titleVisibility: .visible) {
            Button("Cancel step", role: .destructive) { control("cancel_step", step.id, "", {}) }
            Button("Keep it", role: .cancel) {}
        }
    }

    @ViewBuilder private var decision: some View {
        let actions = guiding ? [("steer", "Send guidance")] : Self.choices[step.state] ?? []
        if !actions.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(guiding ? "The agent reads this before it goes on." : step.state == "uncertain" ? "Check that nothing from this step is still running. It is not repeated."
                     : step.state == "approval" ? "This step waits for your approval to start." : "This result waits for your review.").fixedSize(horizontal: false, vertical: true)
                TextField(guiding ? "Guidance" : "Reason", text: $text, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder)
                    .accessibilityLabel(guiding ? "Guidance" : "Reason for your decision")
                HStack {
                    ForEach(Array(actions.enumerated()), id: \.offset) { index, choice in
                        actionButton(choice.1, prominent: index == 0) { control(choice.0, step.id, text) { text = ""; guiding = false } }
                    }
                    if guiding { Button("Back") { guiding = false }.buttonStyle(.borderless) }
                }
            }.padding(10).background(guiding ? Color.group : Color.orange.opacity(0.14), in: .rect(cornerRadius: 10))
        }
    }
    @ViewBuilder private func actionButton(_ title: String, prominent: Bool, run: @escaping () -> Void) -> some View {
        let button = Button(title, action: run).disabled(busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        if prominent { button.buttonStyle(.borderedProminent) } else { button }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let answer = step.result?.answer { Text("Result").font(.headline); RichText(answer) }
            Text("Done when").font(.headline)
            Text(step.acceptance ?? "").textSelection(.enabled)
            FactList([("Kind", step.kind.map(Words.plain)), ("Agent", step.targetUsed ?? step.target ?? "Chosen automatically"), ("After", step.dependsOn?.joined(separator: ", ")),
                      ("Reserves", step.resources?.joined(separator: ", ")), ("Added by", step.parentStep), ("Continues", step.resumeFrom),
                      ("Guidance waiting", step.boundaryGuidance.flatMap { $0.isEmpty ? nil : "\($0.count)" }), ("Review", step.reviewEvidence), ("Pipeline lookup", step.ciReadError)])
            if let ci = step.ciEvidence, !ci.isNull { PipelineEvidence(ci: ci) }
            if let handoff = step.handoff {
                Text("Handed on").font(.headline)
                Text(handoff.summary ?? "").textSelection(.enabled)
                ForEach(Array((handoff.evidence ?? []).enumerated()), id: \.offset) { Text($1).textSelection(.enabled) }
            }
            ChipFlow {
                if !step.done {
                    if canGuide, !guiding { Button("Guide") { guiding = true }.disabled(busy) }
                    Button(step.cancelling ? "Being cancelled" : "Cancel step") { asking = true }.disabled(busy || step.cancelling)
                }
                Button("Open as task") { router.open(.work, "tasks", flow.id + "/" + step.id) }.buttonStyle(.link)
            }
        }
    }
}

private struct PipelineEvidence: View {
    let ci: JSON
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(ci["project"].string ?? "") pipeline \(ci["pipelineId"].int.map(String.init) ?? ""): \(ci["status"].string ?? "")")
            Text("Commit " + (ci["sha"].string ?? ""))
            Text("Source: " + (ci["source"].string ?? "webhook") + (ci["worktreeId"].string.map { " / worktree " + $0 } ?? ""))
            if let iid = ci["mergeRequest"]["iid"].int { Text("MR !\(iid): \(ci["mergeRequest"]["status"].string ?? "")") }
            ForEach(Array(ci["jobs"].array.enumerated()), id: \.offset) { _, job in
                Text("\(job["name"].string ?? ""): \(job["status"].string ?? "")" + (job["id"].int.map { "  / job \($0)" } ?? ""))
                ForEach(Array(job["artifacts"].array.enumerated()), id: \.offset) { _, artifact in Text("Artifact: \(artifact["filename"].string ?? "") (\(artifact["type"].string ?? ""))") }
                if let excerpt = job["failureExcerpt"].string, !excerpt.isEmpty { CodeBlock(text: excerpt) }
            }
        }.font(.callout).textSelection(.enabled)
    }
}
