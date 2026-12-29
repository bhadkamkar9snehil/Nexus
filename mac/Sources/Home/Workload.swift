import SwiftUI

private let workloadStates = ["passed", "blocked", "error", "running", "unconfirmed"]
private let durationBins: [(String, Double, Double)] = [("Under 1 s", 0, 1000), ("1 to 5 s", 1000, 5000), ("5 to 20 s", 5000, 20_000), ("20 to 60 s", 20_000, 60_000), ("Over 60 s", 60_000, .infinity)]

/// How the calls are spread over the tools, with their results, and how long they took.
struct CallWorkload: View {
    let runs: [Run]
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 24) { tools.frame(minWidth: 380, idealWidth: 380); spread.frame(minWidth: 260, idealWidth: 260) }
            VStack(alignment: .leading, spacing: 16) { tools; spread }
        }
    }
    private var tools: some View {
        let grouped = Dictionary(grouping: runs, by: \.tool).sorted { ($1.value.count, $0.key) < ($0.value.count, $1.key) }
        return ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: 20)], alignment: .leading, spacing: 8) {
                ForEach(grouped, id: \.key) { tool, rows in
                    let counts = workloadStates.map { state in (state, rows.filter { $0.shownStatus == state }.count) }
                    VStack(spacing: 3) {
                        HStack {
                            Text(Words.tool(tool)).lineLimit(1).help(tool)
                            Spacer()
                            Text("\(rows.count)").foregroundStyle(.secondary).monospacedDigit()
                        }.font(.callout)
                        GeometryReader { room in
                            HStack(spacing: 0) {
                                ForEach(counts, id: \.0) { state, count in
                                    HomeFormat.color(state).frame(width: room.size.width * Double(count) / Double(rows.count))
                                }
                            }
                        }.frame(height: 5).background(Color.group).clipShape(.capsule)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Words.tool(tool))
                    .accessibilityValue(counts.filter { $0.1 > 0 }.map { "\($0.1) \($0.0)" }.joined(separator: ", "))
                    .help(counts.filter { $0.1 > 0 }.map { "\($0.1) \($0.0)" }.joined(separator: ", "))
                }
            }
        }.frame(height: min(280, CGFloat((grouped.count + 1) / 2) * 34 + 8))
    }
    private var spread: some View {
        let counts = durationBins.map { bin in (bin.0, runs.filter { run in run.ms.map { $0 >= bin.1 && $0 < bin.2 } ?? false }.count) }
        let most = max(1, counts.map(\.1).max() ?? 1)
        return VStack(spacing: 6) {
            ForEach(counts, id: \.0) { label, count in
                HStack(spacing: 8) {
                    Text(label).foregroundStyle(.secondary).frame(width: 76, alignment: .leading)
                    GeometryReader { room in
                        RoundedRectangle(cornerRadius: 3).fill(.tint).frame(width: room.size.width * Double(count) / Double(most))
                    }.frame(height: 10).background(Color.group, in: .rect(cornerRadius: 3))
                    Text("\(count)").monospacedDigit().frame(width: 40, alignment: .trailing)
                }.font(.caption)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(counts.map { "\($0.0): \($0.1)" }.joined(separator: ", "))
    }
}

/// Image and screen checks in this period; the calls themselves are under Calls, kind Visual.
struct ImageCheckUse: View {
    let runs: [Run]
    var body: some View {
        let visual = runs.filter { $0.tool.hasPrefix("visual_") }
        if !visual.isEmpty {
            let asked = visual.filter { $0.visual?.cacheHit != nil }, cost = visual.reduce(0) { $0 + ($1.estimatedJevUsd ?? 0) }
            More("Image and screen checks", note: Words.many(visual.count, "call")) {
                CallFacts([("Answered from saved results", asked.isEmpty ? nil : "\(Words.number(Double(asked.filter { $0.visual?.cacheHit == true }.count))) of \(Words.number(Double(asked.count)))"),
                           ("Uncertain answers", Words.number(Double(visual.filter { $0.visual?.verdict == "uncertain" }.count))),
                           ("Failed or blocked", Words.number(Double(visual.filter(\.failed).count))), ("Estimated cost", cost != 0 ? Words.money(cost) : nil)])
            }
        }
    }
}
