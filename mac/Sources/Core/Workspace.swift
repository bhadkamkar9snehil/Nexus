// Agents, workflows and tasks, and the one list of work that Home, Messages and Work show. Same rules as monitor-ui/agent-workspace.tsx.
import SwiftUI

struct Agent: Codable, Identifiable, Hashable, Sendable {
    var id: String, address: String, peer: String, runtime: String, model: String?, available: Bool, enabled: Bool, busy: Bool?, adapter: String?, recentTurns: Int?, maxTurnsPerHour: Int?
    var state: String {
        !enabled ? "Disabled" : !available ? "Unavailable" : adapter != "supported" ? "Unverified" : busy == true ? "Busy" : maxTurnsPerHour.map { (recentTurns ?? 0) >= $0 } == true ? "Turn limit" : "Available"
    }
}
struct TokenUse: Codable, Hashable, Sendable { var inputTokens: Double?, outputTokens: Double? }
struct WorkResult: Codable, Hashable, Sendable { var answer: String?, executionMs: Double?, usage: TokenUse? }
struct WorkStep: Codable, Identifiable, Hashable, Sendable {
    struct Handoff: Codable, Hashable, Sendable { var summary: String?, evidence: [String]? }
    struct Pipeline: Codable, Hashable, Sendable { var project: String?, pipelineId: Int?, status: String? }
    var id: String, goal: String, acceptance: String?, state: String, kind: String?, priority: Int?, target: String?, targetUsed: String?, dependsOn: [String]?, jobId: String?, note: String?
    var updatedAt: Milliseconds?, startedAt: Milliseconds?, result: WorkResult?, reviewEvidence: String?, handoff: Handoff?, ciEvidence: Pipeline?
}
struct Workflow: Codable, Identifiable, Hashable, Sendable {
    struct Usage: Codable, Hashable, Sendable { var reported: Double?, unknown: Double? }
    var id: String, title: String, project: String?, state: String, revision: Int, deadline: String?, steps: [WorkStep], usage: Usage?
}
struct Job: Codable, Identifiable, Hashable, Sendable {
    struct Context: Codable, Hashable, Sendable { var text: String?, chars: Int? }
    struct Receipt: Codable, Hashable, Sendable { var messageId: String? }
    struct Request: Codable, Hashable, Sendable { var goal: String?, acceptance: String?, project: String?, kind: String?, priority: Int?, deadline: String? }
    var id: String, state: String, target: String?, createdAt: Milliseconds?, updatedAt: Milliseconds?, direction: String?, remoteId: String?, peer: String?, context: Context?, receipt: Receipt?, request: Request?, result: WorkResult?
}
struct Workflows: Codable, Sendable { var workflows: [Workflow]? }
struct Jobs: Codable, Sendable { var jobs: [Job]? }
struct Fleet: Decodable, Sendable { let own: String?, agents: [Agent]
    private enum CodingKeys: String, CodingKey { case own = "self", agents }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        own = try values.decodeIfPresent(String.self, forKey: .own)
        agents = try values.decodeIfPresent([Agent].self, forKey: .agents) ?? []
    }
}
extension Feeds {
    @MainActor static var workflows: Feed<Workflows> { .at("/api/workflows") }
    @MainActor static var jobs: Feed<Jobs> { .at("/api/fleet/jobs") }
    @MainActor static var fleet: Feed<Fleet> { .at("/api/fleet?public=1") }
}

/// A step of a workflow, or a task given to one agent.
struct WorkItem: Identifiable, Hashable, Sendable {
    var id: String, title: String, agent: String, state: String, kind: String, project: String, deadline: Date?, goal: String, acceptance: String, step: WorkStep?, workflow: Workflow?, job: Job?
    var name: String { goal.split(whereSeparator: \.isNewline).first.map(String.init) ?? title }
    var shortAgent: String { agent.split(separator: "/").last.map(String.init) ?? agent }
    /// "builder on studio-pc" for studio-pc/builder.
    var agentAndComputer: String { agent.split(separator: "/").reversed().joined(separator: " on ") }
    var when: Milliseconds? { step?.updatedAt ?? job?.updatedAt ?? job?.createdAt }
    var result: WorkResult? { step?.result ?? job?.result }
    var ended: Bool { Self.endStates.contains(state) }
    var needsPerson: Bool { Self.waitStates.contains(state) }
    var route: Route { Route(.work, "tasks", id) }
    private static let endStates: Set = ["accepted", "completed", "failed", "blocked", "cancelled", "skipped", "rejected", "replaced"]
    private static let waitStates: Set = ["approval", "review", "uncertain", "unconfirmed", "blocked", "failed", "delivery_unknown", "ci_wait"]

    @MainActor static func current() -> [WorkItem] { all(Feeds.workflows.value?.workflows ?? [], Feeds.jobs.value?.jobs ?? []) }
    static func all(_ workflows: [Workflow], _ jobs: [Job]) -> [WorkItem] {
        let byId = Dictionary(jobs.map { ($0.id, $0) }) { $1 }, inSteps = Set(workflows.flatMap { $0.steps.compactMap(\.jobId) })
        return workflows.flatMap { flow in flow.steps.map { step in
            WorkItem(id: flow.id + "/" + step.id, title: step.id, agent: step.targetUsed ?? step.target ?? "Automatic", state: step.state, kind: step.kind ?? "Task", project: flow.project ?? flow.title,
                     deadline: flow.deadline.flatMap(Words.date(iso:)), goal: step.goal, acceptance: step.acceptance ?? "Not recorded", step: step, workflow: flow, job: step.jobId.flatMap { byId[$0] })
        } } + jobs.filter { !inSteps.contains($0.id) }.map { job in
            WorkItem(id: job.id, title: job.request?.goal ?? job.id, agent: job.target ?? "Unknown", state: job.state, kind: job.request?.kind ?? "Task", project: job.request?.project ?? "Unscoped",
                     deadline: job.request?.deadline.flatMap(Words.date(iso:)), goal: job.request?.goal ?? job.id, acceptance: job.request?.acceptance ?? "Not recorded", step: nil, workflow: nil, job: job)
        }
    }
}
