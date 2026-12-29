import SwiftUI

/// Everything recorded about one call. Names and sizes of its contents only; the contents are never kept.
struct CallDetail: View {
    let run: Run, runs: [Run], now: Milliseconds
    let close: () -> Void
    let select: (String) -> Void

    var body: some View {
        let ms = run.duration(at: now)
        let trace = run.traceId.map { id in runs.filter { $0.traceId == id }.sorted { $0.started < $1.started } } ?? []
        let use = useRows, visual = visualRows
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(Words.tool(run.tool)).font(.headline).lineLimit(2).help(run.tool).accessibilityAddTraits(.isHeader)
                        HStack(spacing: 6) {
                            StateLabel(run.shownStatus)
                            Text([ms.map(Words.duration), HomeFormat.clock(run.started)].compactMap { $0 }.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).monospacedDigit()
                        }
                    }
                    Spacer()
                    HomeClose(close: close)
                }
                if let problem = run.errorType { Text("Error: " + problem).font(.callout).foregroundStyle(Color.dangerText).textSelection(.enabled) }
                if trace.count > 1 { CallTrace(trace: trace, chosen: run.id, now: now, select: select) }
                else { CallPhases(run: run, total: ms) }
                More("Facts") { CallFacts(contextRows) }
                if use.contains(where: { $0.1 != nil }) { More("Tokens and cost") { CallFacts(use) } }
                More("Timing") { CallFacts(timeRows(ms)) }
                if visual.contains(where: { $0.1 != nil }) { More("Image check") { CallFacts(visual) } }
                More("Request and response", note: "Names and sizes") {
                    VStack(alignment: .leading, spacing: 6) {
                        fields("Request", run.requestFields, run.requestBytes)
                        fields("Response", run.responseFields, run.responseBytes)
                        Text("Contents are never recorded.").font(.callout).foregroundStyle(.secondary)
                    }
                }
                More("Identifiers") { CallFacts(idRows) }
            }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Call details")
    }

    private var contextRows: [(String, String?)] {
        let client = [run.client, run.clientVersion].compactMap { $0 }.joined(separator: " ")
        return [("Agent", run.agentId), ("Client", client), ("Computer", run.device), ("Other computer", run.peer), ("Backend", run.backend), ("Outcome", run.outcome), ("Error", run.errorType),
                ("Jev decisions", run.decisions.flatMap { $0 > 0 ? String($0) : nil }), ("Actions", run.steps.flatMap { $0 > 0 ? String($0) : nil })]
    }
    private func timeRows(_ ms: Double?) -> [(String, String?)] {
        [("Started", HomeFormat.stamp(run.started)), ("Finished", run.ms.map { HomeFormat.stamp(run.started + $0) }), ("Total", ms.map(Words.duration)),
         ("Waiting", HomeFormat.span(run.queueMs)), ("Preparing", HomeFormat.span(run.preparationMs)), ("Working", HomeFormat.span(run.executionMs))]
    }
    private var useRows: [(String, String?)] {
        [("Tokens in", run.inputTokens.map { $0.formatted() }), ("Tokens out", run.outputTokens.map { $0.formatted() }), ("Estimated Jev cost", run.estimatedJevUsd.map(Words.money)),
         ("Complete", run.usagePartial == true ? "Partly reported" : nil)]
        + (run.usageSamples ?? []).map { ("After " + Words.duration($0.atMs), "\(Words.number($0.inputTokens)) in, \(Words.number($0.outputTokens)) out") }
    }
    private var visualRows: [(String, String?)] {
        [("Model", run.visual?.model), ("Verdict", run.visual?.verdict), ("Saved answer used", HomeFormat.yes(run.visual?.cacheHit)), ("Repeated request", HomeFormat.yes(run.visual?.deduplicated)),
         ("Observations", run.visual?.observations.map(String.init)), ("Image hashes", run.visual?.assetHashes?.joined(separator: ", ")), ("Contract hash", run.visual?.contractHash)]
    }
    private var idRows: [(String, String?)] {
        let transfer = [run.transferDirection, HomeFormat.bytes(run.transferBytes)].compactMap { $0 }.joined(separator: ", ")
        return [("Call", run.id), ("Trace", run.traceId), ("Span", run.spanId), ("Parent span", run.parentSpanId), ("Session", run.session), ("Task", run.taskId), ("Agent task", run.fleetJobId),
                ("Workflow", run.workflowId), ("Step", run.workflowStepId), ("Message", run.messageId), ("Message kind", run.messageKind), ("Responder", run.responder), ("Source", run.source),
                ("Hop", run.hop.map(String.init)), ("HTTP status", run.httpStatus.map(String.init)), ("Transfer", transfer)]
    }

    @ViewBuilder private func fields(_ title: String, _ list: [FieldShape]?, _ size: Double?) -> some View {
        Text(size.map { "\(title) \(Words.number($0)) B" } ?? title).font(.callout.bold())
        if let list, !list.isEmpty {
            CallFacts(list.map { field in
                let extra = field.bytes.map { " · " + Words.number(Double($0)) + " B" } ?? field.count.map { " · " + Words.many($0, "item") } ?? ""
                return (field.name, field.type + extra)
            })
        } else { Text("Not recorded").font(.callout).foregroundStyle(.secondary) }
    }
}

/// Where the time of a single call went, step after step.
private struct CallPhases: View {
    let run: Run, total: Double?
    var body: some View {
        let parts: [(String, Double)] = [("Waiting", run.queueMs), ("Preparing", run.preparationMs), ("Working", run.executionMs)].compactMap { name, ms in ms.map { (name, $0) } }
        let shown = parts.isEmpty ? total.map { [("Total", $0)] } ?? [] : parts
        let whole = max(1, shown.reduce(0) { $0 + $1.1 })
        VStack(spacing: 6) {
            ForEach(shown.indices, id: \.self) { index in
                let before = shown[..<index].reduce(0) { $0 + $1.1 }
                HStack(spacing: 8) {
                    Text(shown[index].0).foregroundStyle(.secondary).frame(width: 66, alignment: .leading)
                    GeometryReader { room in
                        Capsule().fill(run.failed ? Color.markFailed : Color.markNormal)
                            .frame(width: max(3, room.size.width * shown[index].1 / whole))
                            .offset(x: min(room.size.width - 3, room.size.width * before / whole))
                    }.frame(height: 8)
                    Text(Words.duration(shown[index].1)).monospacedDigit().frame(width: 76, alignment: .trailing)
                }.font(.caption).accessibilityElement(children: .combine)
            }
        }.padding(.vertical, 4)
    }
}

/// The calls of one trace on a shared clock; choosing one shows its details.
private struct CallTrace: View {
    let trace: [Run], chosen: String, now: Milliseconds
    let select: (String) -> Void
    var body: some View {
        let axis = RunAxis(trace, now: now), failed = trace.filter(\.failed).count
        VStack(alignment: .leading, spacing: 0) {
            Text("\(Words.duration(axis.end - axis.start)) from first to last" + (failed > 0 ? " · \(failed) failed or blocked" : "")).font(.caption.monospacedDigit()).foregroundStyle(.secondary).padding(.bottom, 6)
            ForEach(trace) { run in
                Button { select(run.id) } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(run.tool).font(.caption.monospaced()).lineLimit(1).truncationMode(.middle).help(run.tool)
                            Spacer()
                            StateLabel(run.shownStatus)
                        }
                        HStack {
                            Text("+" + Words.duration(run.started - axis.start))
                            Spacer()
                            Text(run.duration(at: now).map(Words.duration) ?? "Not recorded")
                        }.font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        RunTimingBar(run: run, axis: axis, now: now)
                    }.padding(6).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .background(.tint.opacity(run.id == chosen ? 0.15 : 0), in: .rect(cornerRadius: 6))
                .accessibilityLabel("Inspect trace call \(run.id): \(run.tool)")
                .accessibilityAddTraits(run.id == chosen ? .isSelected : [])
                Divider()
            }
        }.accessibilityElement(children: .contain).accessibilityLabel("Trace calls")
    }
}
