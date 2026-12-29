// How agents have done, what another routing choice would have done, and the folders in use.
// From monitor-ui/fleet-controls.tsx, limits.tsx and workspaces.tsx.
import SwiftUI

private func percent(_ rate: Double?) -> String? { rate.map { "\(Int(($0 * 100).rounded()))%" } }
private func counted(_ values: JSON, lower: Bool = true) -> String {
    values.object.sorted { $0.key < $1.key }.map { "\(lower ? Words.plain($0.key).lowercased() : $0.key) \(Words.number($0.value.number ?? 0))" }.joined(separator: ", ")
}

struct Outcomes: View {
    @Local private var report = JSON.null
    @Local private var error = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if report.isNull { Text(error.isEmpty ? "Loading…" : error).foregroundStyle(.secondary) }
            else {
                let rows = report["executionRows"].array
                if rows.isEmpty { Text("No finished tasks to compare yet.") }
                let slowest = rows.compactMap { $0["medianDurationMs"].number }.max() ?? 0
                ForEach(rows.map { $0["target"].string ?? "" }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }, id: \.self) { target in
                    Text(target).fontWeight(.semibold).lineLimit(1).truncationMode(.middle).help(target)
                    ForEach(Array(rows.filter { $0["target"].string ?? "" == target }.enumerated()), id: \.offset) { _, row in outcome(row, slowest: slowest) }
                }
                ForEach(Array(report["recommendations"].array.enumerated()), id: \.offset) { _, item in
                    let status = item["status"].string ?? ""
                    Text("\(Text(Words.plain(item["kind"].string ?? "") + ":").bold()) \(item["recommendation"].string ?? (status == "insufficient" ? "not enough reviewed tasks to recommend an agent" : Words.plain(status).lowercased()))")
                }
                Text("A recommendation needs \(report["minSamples"].int ?? 0) reviewed tasks for each agent. \(report["limitations"].string ?? "")").font(.caption).foregroundStyle(.secondary)
            }
        }
        .textSelection(.enabled)
        .task {
            do { report = try await API.get("/api/fleet/outcomes", as: JSON.self); error = "" } catch { self.error = error.localizedDescription }
        }
    }
    private func outcome(_ row: JSON, slowest: Double) -> some View {
        let extras = [(row["ciSamples"].int ?? 0) > 0 ? "pipelines " + counted(row["ci"]) : nil, (row["reworkSamples"].int ?? 0) > 0 ? "\(row["reworkSamples"].int ?? 0) reworked" : nil,
                      (row["steeredSamples"].int ?? 0) > 0 ? "\(row["steeredSamples"].int ?? 0) guided" : nil, row["medianReportedCostUsd"].number.map { String(format: "$%.4f each", $0) },
                      row["medianTokens"].number.map { "usual tokens \(Int($0).formatted())" }, counted(row["overrides"])].compactMap { $0 }.filter { !$0.isEmpty }
        let model = [row["model"].string, row["effort"].string].compactMap { $0 }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 4) {
            Text([Words.plain(row["kind"].string ?? ""), model, "\(row["samples"].int ?? 0) runs"].filter { !$0.isEmpty }.joined(separator: " · ")).foregroundStyle(.secondary).lineLimit(1)
            MeasureBar(label: "Accepted", fraction: row["acceptanceRate"].number, value: percent(row["acceptanceRate"].number).map { "\($0) of \(row["reviewSamples"].int ?? 0)" } ?? "Not reviewed")
            MeasureBar(label: "Usual time", fraction: row["medianDurationMs"].number.map { $0 / max(1, slowest) }, value: row["medianDurationMs"].number.map { Words.duration(($0 / 1000).rounded() * 1000) + (row["durationSamples"].int.map { " (\($0))" } ?? "") } ?? "Unknown")
            if !extras.isEmpty { More("More figures") { Text(extras.joined(separator: " · ")) } }
        }.font(.callout)
    }
}

/// One measured value as a bar with its figure; no bar when it is not known.
private struct MeasureBar: View {
    let label: String, fraction: Double?, value: String
    var body: some View {
        HStack(spacing: 10) {
            Text(label).frame(width: 90, alignment: .leading)
            if let fraction { CapacityBar(fraction: fraction) } else { Spacer(minLength: 0) }
            Text(value).monospacedDigit().foregroundStyle(.secondary).frame(width: 110, alignment: .trailing).lineLimit(1)
        }.accessibilityElement(children: .combine)
    }
}

/// The service's names for the ways of choosing an agent, in the words of the New task page.
private func strategy(_ name: String) -> String { ["priority": "Profile priority", "fastest": "Fastest so far", "lowest_tokens": "Fewest tokens so far"][name] ?? Words.plain(name) }
private func plainReason(_ text: String) -> String { ["lowest_tokens", "fastest", "priority"].reduce(text) { $0.replacingOccurrences(of: $1, with: strategy($1)) } }

struct PolicyReplay: View {
    let dirty: Bool
    let changed: () -> Void
    @Local private var replay = JSON.null
    @Local private var error = ""
    @Local private var asked: JSON?
    @Local private var action = Action()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ProblemText(action.failed ? action.note : error)
            if replay.isNull { if error.isEmpty { Text("Loading…").foregroundStyle(.secondary) } }
            else { content }
        }
        .task { await load() }
        .confirmationDialog("Apply this routing policy change?", isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } }), titleVisibility: .visible) {
            Button("Apply") { if let body = asked { apply(body) } }
            Button("Cancel", role: .cancel) {}
        }
    }
    @ViewBuilder private var content: some View {
        let groups = replay["groups"].array, history = replay["history"].array
        if groups.isEmpty { Text("No reviewed tasks yet, so there is nothing to compare.") }
        ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
            let alternatives = group["alternatives"].array
            let slowest = ([group["baselineReplay"]] + alternatives).compactMap { $0["medianDurationMs"].number }.max() ?? 0
            VStack(alignment: .leading, spacing: 8) {
                Text("\(Words.plain(group["kind"].string ?? "")): \(Words.many(group["samples"].int ?? 0, "record")), now \(group["baseline"].string.map(strategy) ?? "Mixed")").fontWeight(.semibold)
                score("Current policy", group["baselineReplay"], slowest: slowest)
                ForEach(Array(alternatives.enumerated()), id: \.offset) { _, other in score(strategy(other["strategy"].string ?? ""), other, slowest: slowest) }
                Text(plainReason(group["reason"].string ?? ""))
                if let recommended = group["recommendation"].string {
                    Button("Promote " + strategy(recommended).lowercased()) { ask("promote", kind: group["kind"].string, strategy: recommended) }.disabled(dirty || action.busy)
                }
                Divider()
            }
        }
        Text(replay["limitations"].string ?? "").font(.caption).foregroundStyle(.secondary)
        ForEach(Array(history.enumerated()), id: \.offset) { _, item in Text("\(Words.plain(item["action"].string ?? "")), revision \(item["appliedRevision"].int ?? 0): \(Words.plain(item["state"].string ?? "").lowercased())") }
        if history.first?["state"].string == "applied" {
            Button("Restore the previous rules") { ask("rollback") }.disabled(dirty || action.busy || replay["revision"] != history.first?["appliedRevision"])
        }
    }
    private func score(_ title: String, _ a: JSON, slowest: Double) -> some View {
        let accepted = percent(a["acceptanceRate"].number) ?? "Unknown"
        let runtime = a["medianDurationMs"].number.map { Words.number($0) } ?? "Unknown", tokens = a["medianTokens"].number.map { Words.number($0) } ?? "Unknown"
        let cost = a["medianReportedCostUsd"].number.map { String(format: "%.4f", $0) } ?? "Unknown"
        let pipelines = (a["ciSamples"].int ?? 0) > 0 ? counted(a["ci"], lower: false) : "Unknown"
        return VStack(alignment: .leading, spacing: 4) {
            Text(title)
            MeasureBar(label: "Accepted", fraction: a["acceptanceRate"].number, value: accepted)
            MeasureBar(label: "Usual time", fraction: a["medianDurationMs"].number.map { $0 / max(1, slowest) }, value: a["medianDurationMs"].number.map { Words.duration(($0 / 1000).rounded() * 1000) + (a["durationSamples"].int.map { " (\($0))" } ?? "") } ?? "Unknown")
            More("All figures") {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(a["matched"].int ?? 0) matched, \(a["changed"].int ?? 0) unknown alternatives, \(a["unroutable"].int ?? 0) unroutable; acceptance \(accepted)")
                    Text("Median runtime \(runtime) ms (\(a["durationSamples"].int ?? 0)); tokens \(tokens) (\(a["tokenSamples"].int ?? 0)); reported USD \(cost) (\(a["costSamples"].int ?? 0))")
                    Text(["CI \(pipelines)", "rework \(a["reworkSamples"].int ?? 0)", "steering \(a["steeredSamples"].int ?? 0)", counted(a["overrides"])].filter { !$0.isEmpty }.joined(separator: "; "))
                }
            }
        }.font(.callout).textSelection(.enabled)
    }
    private func load() async {
        do { replay = try await API.get("/api/fleet/policy-replay", as: JSON.self); error = "" } catch { self.error = error.localizedDescription }
    }
    private func ask(_ name: String, kind: String? = nil, strategy: String? = nil) {
        var body: [String: JSON] = ["action": .string(name), "revision": replay["revision"], "evidenceHash": replay["evidenceHash"], "confirm": true]
        if let kind { body["kind"] = .string(kind) }
        if let strategy { body["strategy"] = .string(strategy) }
        asked = .object(body)
    }
    private func apply(_ body: JSON) {
        action.run {
            try await API.post("/api/fleet/policy-change", body)
            changed()
            await load()
        }
    }
}

private struct WorkspaceRecord: Decodable, Identifiable, Sendable {
    var id: String, agent: String?, jobId: String?, mode: String?, base: String?, workspace: String?, branch: String?, baseCommit: String?, state: String?, updatedAt: Milliseconds?, note: String?, reconciliation: String?
}
private struct WorkspaceList: Decodable, Sendable { var workspaces: [WorkspaceRecord]? }

struct Workspaces: View {
    private let feed = Feed<WorkspaceList>.at("/api/fleet/workspaces", every: .seconds(5))
    @Local private var selected = ""
    @Local private var evidence = ""
    @Local private var action = Action()

    var body: some View {
        let rows = feed.value?.workspaces ?? []
        VStack(alignment: .leading, spacing: 8) {
            ProblemText(action.failed ? action.note : feed.error ?? "")
            if feed.value == nil { if feed.error == nil { Text("Loading…").foregroundStyle(.secondary) } }
            else if rows.isEmpty { Text("No agent has used a folder with Full execution yet.") }
            ForEach(rows) { row in
                Button { selected = selected == row.id ? "" : row.id; evidence = "" } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text(row.agent ?? "").fontWeight(.medium).lineLimit(1)
                            Text(Words.plain(row.mode ?? "")).foregroundStyle(.secondary)
                            Spacer(minLength: 8)
                            StateLabel(row.state ?? "")
                        }
                        HStack {
                            Text(row.workspace ?? "").font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).help(row.workspace ?? "")
                            Spacer(minLength: 8)
                            Text(row.updatedAt.map(Words.time) ?? "").font(.callout).foregroundStyle(.secondary).monospacedDigit().fixedSize()
                        }
                    }.contentShape(.rect)
                }.buttonStyle(.plain).accessibilityAddTraits(selected == row.id ? .isSelected : [])
                if selected == row.id { record(row) }
                Divider()
            }
        }.following(feed)
    }
    private func record(_ row: WorkspaceRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(row.agent ?? "") · \(Words.plain(row.state ?? ""))").fontWeight(.medium)
            FactList([("Record", row.id), ("Original", row.base), ("Folder", row.workspace), ("Branch", row.branch), ("From commit", row.baseCommit), ("Task", row.jobId), ("Note", row.note), ("Settled", row.reconciliation)])
            if row.state == "attention" {
                Text("Check that the agent and everything it started have stopped, and look at the Git changes. This only frees the folder; nothing is deleted or merged.").font(.callout).foregroundStyle(.secondary)
                LongField(label: "What you checked", text: $evidence)
                Button("Free this folder") {
                    let note = evidence
                    action.run {
                        try await API.post("/api/fleet/workspaces/reconcile/" + API.part(row.id), ["confirm": true, "evidence": .string(note)])
                        evidence = ""
                        await feed.refresh()
                    }
                }.disabled(action.busy || evidence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }.textSelection(.enabled).padding(.leading, 12)
    }
}
