import Charts
import SwiftUI

/// What one tool spent in one slot of time.
private struct UseSlice: Identifiable {
    let at: Milliseconds, series: String, low: Double, high: Double
    var id: String { "\(at) \(series)" }
}
private let others = "Other"

/// The width of a time slot: the smallest round one that needs no more than 48 across the calls.
func usageSlot(_ runs: [Run]) -> Milliseconds {
    let span = (runs.map(\.started).max() ?? 0) - (runs.map(\.started).min() ?? 0)
    return [60_000.0, 300_000, 900_000, 3_600_000, 6 * 3_600_000, 86_400_000].first { span / $0 <= 48 } ?? 7 * 86_400_000
}
/// Slots start on the local clock, so that a day begins at midnight.
func usageSlotStart(_ at: Milliseconds, _ slot: Milliseconds) -> Milliseconds {
    let offset = Double(TimeZone.current.secondsFromGMT(for: Words.date(at))) * 1000
    return ((at + offset) / slot).rounded(.down) * slot - offset
}

/// Cost and tokens over time, stacked by tool: the five that spend most and the rest together.
struct UsageOverTime: View {
    let runs: [Run], selected: Milliseconds?
    let select: (Milliseconds) -> Void

    var body: some View {
        let slot = usageSlot(runs)
        let ranked = Dictionary(grouping: runs, by: \.tool).map { tool, rows in (tool, rows.reduce(0) { $0 + ($1.estimatedJevUsd ?? 0) }, rows.reduce(0) { $0 + tokens($1) }) }
            .sorted { ($1.1, $1.2, $0.0) < ($0.1, $0.2, $1.0) }
        let top = ranked.prefix(5).map(\.0)
        let series = top.map(Words.tool) + (ranked.count > 5 ? [others] : [])
        let colors = Array(Color.markSeries.prefix(top.count)) + (ranked.count > 5 ? [Color.markQuiet] : [])
        VStack(alignment: .leading, spacing: 14) {
            chart("Estimated cost", slot: slot, top: top, series: series, colors: colors, write: Words.money, legend: true) { $0.estimatedJevUsd ?? 0 }
            chart("Tokens", slot: slot, top: top, series: series, colors: colors, write: Words.number, legend: false, value: tokens)
        }
    }
    private func tokens(_ run: Run) -> Double { (run.inputTokens ?? 0) + (run.outputTokens ?? 0) }

    private func slices(_ slot: Milliseconds, _ top: [String], _ value: (Run) -> Double) -> [UseSlice] {
        var sums: [Milliseconds: [String: Double]] = [:]
        for run in runs where value(run) > 0 {
            sums[usageSlotStart(run.started, slot), default: [:]][top.contains(run.tool) ? Words.tool(run.tool) : others, default: 0] += value(run)
        }
        return sums.flatMap { at, parts in
            var low = 0.0
            return (top.map(Words.tool) + [others]).compactMap { name -> UseSlice? in
                guard let part = parts[name] else { return nil }
                defer { low += part }
                return UseSlice(at: at, series: name, low: low, high: low + part)
            }
        }
    }

    private func chart(_ title: String, slot: Milliseconds, top: [String], series: [String], colors: [Color], write: @escaping (Double) -> String, legend: Bool, value: (Run) -> Double) -> some View {
        let marks = slices(slot, top, value)
        let first = usageSlotStart(runs.map(\.started).min() ?? 0, slot), last = usageSlotStart(runs.map(\.started).max() ?? 0, slot) + slot
        return VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Chart(marks) { mark in
                RectangleMark(xStart: .value("From", Words.date(mark.at + slot * 0.08)), xEnd: .value("To", Words.date(mark.at + slot * 0.92)),
                              yStart: .value(title, mark.low), yEnd: .value(title, mark.high))
                    .foregroundStyle(by: .value("Tool", mark.series))
                    .opacity(selected == nil || selected == mark.at ? 1 : 0.4)
                    .accessibilityLabel("\(mark.series), \(HomeFormat.stamp(mark.at))")
                    .accessibilityValue(write(mark.high - mark.low))
            }
            .chartForegroundStyleScale(domain: series, range: colors)
            .chartXScale(domain: Words.date(first)...Words.date(max(last, first + slot)))
            .chartLegend(legend ? .visible : .hidden)
            .chartYAxis { AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { mark in
                AxisGridLine()
                AxisValueLabel { if let amount = mark.as(Double.self) { Text(amount == 0 ? "0" : write(amount)) } }
            } }
            .chartOverlay { proxy in
                SlotPointer(proxy: proxy, tip: { at in
                    let start = usageSlotStart(at, slot), here = marks.filter { $0.at == start }
                    if here.isEmpty { return nil }
                    return ([HomeFormat.stamp(start)] + here.reversed().map { "\($0.series): \(write($0.high - $0.low))" }).joined(separator: "\n")
                }) { at in
                    let start = usageSlotStart(at, slot)
                    if marks.contains(where: { $0.at == start }) { select(start) }
                }
            }
            .frame(height: legend ? 170 : 130)
        }
    }
}

/// Exact values under the pointer, and a click on a slot of time.
private struct SlotPointer: View {
    let proxy: ChartProxy
    let tip: (Milliseconds) -> String?, select: (Milliseconds) -> Void
    @Local private var pointed: (text: String, x: CGFloat)?

    var body: some View {
        GeometryReader { room in
            let origin = proxy.plotFrame.map { room[$0].origin } ?? .zero
            let moment = { (place: CGPoint) in proxy.value(atX: place.x - origin.x, as: Date.self).map { $0.timeIntervalSince1970 * 1000 } }
            Color.clear.contentShape(.rect)
                .onContinuousHover { phase in
                    if case .active(let place) = phase, let text = moment(place).flatMap(tip) { pointed = (text, place.x) } else { pointed = nil }
                }
                .onTapGesture(coordinateSpace: .local) { place in if let at = moment(place) { select(at) } }
                .overlay(alignment: .topLeading) {
                    if let pointed {
                        Text(pointed.text).font(.caption).padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.regularMaterial, in: .rect(cornerRadius: 6)).fixedSize()
                            .offset(x: min(max(0, pointed.x + 10), max(0, room.size.width - 190))).allowsHitTesting(false)
                    }
                }
        }.accessibilityHidden(true)
    }
}

/// One bar per tool: what it cost, with its calls and tokens in words.
struct ToolBar: Identifiable {
    let id: String, name: String, calls: Int, tokens: Double, cost: Double
}
struct ToolBars: View {
    let tools: [ToolBar], selected: String?
    let select: (String) -> Void
    var body: some View {
        let dearest = tools.map(\.cost).max() ?? 0
        VStack(alignment: .leading, spacing: 2) {
            Text("By tool").font(.headline).accessibilityAddTraits(.isHeader).padding(.bottom, 4)
            ForEach(tools) { tool in
                let facts = "\(Words.many(tool.calls, "call")) · " + (tool.tokens > 0 ? "\(Words.number(tool.tokens)) tokens" : "no tokens reported")
                let cost = tool.cost > 0 ? Words.money(tool.cost) : "—"
                Button { select(tool.id) } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(tool.name).lineLimit(1).help(tool.id)
                            Text(facts).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(cost).monospacedDigit().fixedSize()
                        }
                        GeometryReader { room in
                            Capsule().fill(Color.markNormal).frame(width: tool.cost > 0 ? max(2, room.size.width * tool.cost / dearest) : 0)
                        }.frame(height: 7)
                    }
                    .padding(.horizontal, 8).padding(.vertical, 5).contentShape(.rect)
                    .background(Color.accentColor.opacity(tool.id == selected ? 0.14 : 0), in: .rect(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore).accessibilityLabel(tool.name).accessibilityValue(cost + ", " + facts)
                .accessibilityAddTraits(tool.id == selected ? [.isButton, .isSelected] : .isButton)
            }
        }
    }
}
