// The column beside the task list: the decision that waits, the answer, the facts and what the agent did.
import SwiftUI

struct TaskDetails: View {
    let item: WorkItem
    let runs: Feed<[Run]>
    let close: () -> Void
    @Environment(Router.self) private var router
    @Local private var mode = ExecutionMode.list
    @Local private var related: [Run] = []

    var body: some View {
        let answer = item.result?.answer ?? "", context = item.job?.context
        let evidence = ([item.step?.note] + (item.step?.handoff?.evidence ?? []) + [item.step?.reviewEvidence]).compactMap { $0 }.filter { !$0.isEmpty }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                DetailHead(title: item.name, close: close) { StateLabel(item.state) }
                TaskDecision(item: item).id(item.id + item.state)
                if !answer.isEmpty { RichText(answer) }
                facts
                More("Request", open: answer.isEmpty) {
                    VStack(alignment: .leading, spacing: 8) {
                        RichText(item.goal)
                        Text("Done when").font(.headline)
                        RichText(item.acceptance)
                    }
                }
                if !evidence.isEmpty {
                    More("Evidence", note: "\(evidence.count)") {
                        VStack(alignment: .leading, spacing: 8) { ForEach(Array(evidence.enumerated()), id: \.offset) { Text($1).textSelection(.enabled) } }
                    }
                }
                if !related.isEmpty {
                    More("Calls", note: "\(related.count)") {
                        VStack(alignment: .leading, spacing: 8) {
                            Picker("Show calls as", selection: $mode) { ForEach(ExecutionMode.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.pickerStyle(.segmented).labelsHidden()
                            ExecutionView(runs: related, mode: mode).frame(minHeight: 260)
                        }
                    }
                }
                if let context, let text = context.text {
                    More("What the agent read", note: Words.many(context.chars ?? text.count, "character")) { CodeBlock(text: text) }
                }
                if let workflow = item.workflow {
                    Button("Open workflow " + workflow.title) { router.open(.work, "workflows", workflow.id) }.buttonStyle(.link).lineLimit(1).help(workflow.title)
                }
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityLabel("Task details")
        .onChange(of: runs.value ?? [], initial: true) { _, all in
            related = relatedRuns(all, tasks: Set([item.step?.jobId, item.job?.id, item.job?.remoteId].compactMap { $0 }.filter { !$0.isEmpty }),
                                  messages: Set([item.job?.receipt?.messageId].compactMap { $0 }))
        }
    }
    private var facts: some View {
        let usage = item.result?.usage
        let tokens: String? = if let input = usage?.inputTokens, let output = usage?.outputTokens { Words.number(input + output) } else { nil }
        return FactList([("Agent", item.agent), ("Project", item.project), ("Kind", Words.plain(item.kind)), ("Due", item.deadline.map(Words.time)),
                         ("After", item.step?.dependsOn?.joined(separator: ", ")), ("Priority", (item.step?.priority ?? item.job?.request?.priority).map { "\($0)" }),
                         ("Time taken", item.result?.executionMs.map(Words.duration)), ("Tokens", tokens),
                         ("Pipeline", item.step?.ciEvidence.map { [$0.pipelineId.map(String.init), $0.status].compactMap { $0 }.joined(separator: ", ") })])
    }
}

/// Text an agent was given, as it was: scrolls sideways and selects.
struct CodeBlock: View {
    let text: String
    var body: some View {
        ScrollView { Text(text).font(.callout.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
            .frame(maxHeight: 240).background(Color.group, in: .rect(cornerRadius: 8))
    }
}

/// Approve, reject or settle a step that waits for a person.
struct TaskDecision: View {
    let item: WorkItem
    @Local private var reason = ""
    @Local private var action = Action()

    var body: some View {
        if let workflow = item.workflow, let step = item.step, let choices = Self.choices[item.state] {
            VStack(alignment: .leading, spacing: 8) {
                Text(item.state == "uncertain" ? "Check that nothing from this task is still running. It is then recorded as failed and is not repeated."
                     : item.state == "approval" ? "This task waits for your approval to start." : "This result waits for your review.").fixedSize(horizontal: false, vertical: true)
                TextField("Reason", text: $reason, axis: .vertical).lineLimit(2...6).textFieldStyle(.roundedBorder).accessibilityLabel("Reason for your decision")
                HStack {
                    ForEach(Array(choices.enumerated()), id: \.offset) { index, choice in
                        decisionButton(choice.1, prominent: index == 0) { send(choice.0, workflow: workflow, step: step.id) }
                    }
                }
                ActionNote(action: action)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.orange.opacity(0.14), in: .rect(cornerRadius: 10))
        }
    }
    private static let choices = ["approval": [("approve", "Approve"), ("reject", "Reject")], "review": [("accept", "Accept"), ("reject", "Reject")], "uncertain": [("resolve", "Record as failed")]]
    @ViewBuilder private func decisionButton(_ title: String, prominent: Bool, run: @escaping () -> Void) -> some View {
        let button = Button(title, action: run).disabled(action.busy || reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        if prominent { button.buttonStyle(.borderedProminent) } else { button }
    }
    private func send(_ name: String, workflow: Workflow, step: String) {
        let evidence = reason
        action.run {
            try await API.post("/api/workflows/control/" + API.part(workflow.id), ["action": .string(name), "step": .string(step), "evidence": .string(evidence), "revision": .init(workflow.revision), "confirm": true])
            reason = ""
            await Feeds.workflows.refresh()
        }
    }
}
