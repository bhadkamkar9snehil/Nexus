// What is going on around the open conversation: work first, then the agents on that computer.
import SwiftUI

struct ConversationInspector: View {
    let peer: String
    let model: ConversationModel
    let close: () -> Void
    @Environment(Router.self) private var router
    private let workflows = Feeds.workflows, jobs = Feeds.jobs, fleet = Feeds.fleet

    var body: some View {
        let project = model.selectedThread?.project
        let seenAgents = model.selectedThread?.agents ?? Array(Set(model.threads.flatMap(\.agents))).sorted()
        let open = WorkItem.all(workflows.value?.workflows ?? [], jobs.value?.jobs ?? [])
            .filter { peer.isEmpty || $0.agent == peer || $0.agent.hasPrefix(peer + "/") || (project != nil && $0.project == project) }
            .filter { $0.needsPerson || !$0.ended }
            .enumerated().sorted { a, b in a.element.needsPerson != b.element.needsPerson ? a.element.needsPerson : a.offset < b.offset }.map(\.element)
        let agents = fleet.error == nil ? (fleet.value?.agents ?? []).filter { peer.isEmpty || $0.peer == peer } : []
        VStack(spacing: 0) {
            HStack {
                Text(project ?? "Work").font(.headline).lineLimit(1).help(project ?? "Work").accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Close related work", systemImage: "xmark", action: close).labelStyle(.iconOnly).buttonStyle(.borderless).help("Close related work")
            }.padding(12)
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(open) { item in
                        Button { router.open(item.route) } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.name).fontWeight(.medium).lineLimit(1)
                                HStack { Text(item.shortAgent).foregroundStyle(.secondary).lineLimit(1); Spacer(minLength: 6); StateLabel(item.state) }.font(.callout)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 6).contentShape(.rect)
                        }
                        .buttonStyle(.plain).help(item.goal)
                    }
                    if open.isEmpty { note(emptyWords) }
                    Text("Agents").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.top, 14).padding(.bottom, 2).accessibilityAddTraits(.isHeader)
                    ForEach(agents) { agent in agentRow(agent) }
                    if agents.isEmpty {
                        ForEach(seenAgents, id: \.self) { Text($0).lineLimit(1).help($0).padding(.horizontal, 12).padding(.vertical, 4) }
                        if seenAgents.isEmpty { note(fleet.error != nil ? "Agent inventory unavailable" : "This computer has not reported its agents.") }
                    }
                }
                .padding(.vertical, 8)
            }
        }
        .following(workflows).following(jobs).following(fleet)
        .accessibilityElement(children: .contain).accessibilityLabel("Related work")
    }

    private var emptyWords: String {
        if workflows.error != nil || jobs.error != nil { return "Some work data is unavailable; showing last received records." }
        return workflows.value != nil && jobs.value != nil ? "No open tasks here." : "Loading…"
    }
    private func note(_ text: String) -> some View { Text(text).font(.callout).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.vertical, 6) }

    private func agentRow(_ agent: Agent) -> some View {
        let chosen = model.filter.agent == agent.id
        return Button { model.filter.agent = chosen ? "" : agent.id } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(agent.id).fontWeight(.medium).lineLimit(1)
                HStack {
                    Text(agent.model.flatMap { $0.isEmpty ? nil : $0 } ?? agent.runtime).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(agent.state)
                }.font(.callout).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 6)
            .background(chosen ? Color.accentColor.opacity(0.16) : .clear).contentShape(.rect)
        }
        .buttonStyle(.plain).help("Show only messages of this agent").accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
