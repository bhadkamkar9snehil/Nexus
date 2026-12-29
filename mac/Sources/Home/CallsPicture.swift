import Charts
import SwiftUI

private let results = ["Passed", "Failed or blocked", "Running", "Unconfirmed"]
private let resultColors: [Color] = [.markNormal, .markFailed, .markActive, .markWaiting]
private let resultShapes: [BasicChartSymbolShape] = [.circle, .triangle, .diamond, .square]
private func result(_ status: String) -> String {
    status == "error" || status == "blocked" ? results[1] : status == "running" ? results[2] : status == "passed" ? results[0] : results[3]
}

/// What the calls in view come to, in one sentence. A running or unconfirmed call is not called passed.
func callsFinding(_ rows: [CallRow], during: String) -> String {
    if rows.isEmpty { return "No matching calls\(during)" }
    let failed = rows.filter(\.run.failed)
    if failed.isEmpty {
        if rows.allSatisfy({ $0.status == "passed" }) { return rows.count == 1 ? "The one call\(during) passed" : "All \(Words.number(Double(rows.count))) calls\(during) passed" }
        return "No call failed\(during), out of \(Words.number(Double(rows.count)))"
    }
    let lead = "\(Words.many(failed.count, "call")) failed or \(failed.count == 1 ? "was" : "were") blocked\(during)"
    let tools = Dictionary(grouping: failed, by: \.tool).mapValues(\.count)
    guard let top = tools.max(by: { ($0.value, $1.key) < ($1.value, $0.key) }) else { return lead }
    if failed.count == 1 { return lead + ": " + top.key }
    if top.value == failed.count { return lead + ", all \(top.key)" }
    if top.value * 2 > failed.count { return lead + ", mostly \(top.key)" }
    return top.value > 1 ? lead + ", most often \(top.key) (\(top.value))" : lead
}

/// One point per call: when across, how long up, the result by colour and shape.
struct CallsChart: View {
    let rows: [CallRow], from: Milliseconds, to: Milliseconds, selected: String?
    let select: (String) -> Void

    var body: some View {
        let timed = rows.filter(\.known)
        let present = results.indices.filter { index in timed.contains { result($0.status) == results[index] } }
        let longest = max(10, timed.map(\.duration).max() ?? 10), shortest = max(1, min(longest / 10, timed.map(\.duration).min() ?? 1))
        Chart(timed) { row in
            PointMark(x: .value("Started", Words.date(row.started)), y: .value("Duration", max(1, row.duration)))
                .foregroundStyle(by: .value("Result", result(row.status)))
                .symbol(by: .value("Result", result(row.status)))
                .symbolSize(row.id == selected ? 180 : 36)
                .accessibilityLabel("\(row.tool), \(HomeFormat.clock(row.started))")
                .accessibilityValue("\(Words.duration(row.duration)), \(Words.plain(row.status))")
        }
        .chartForegroundStyleScale(domain: present.map { results[$0] }, range: present.map { resultColors[$0] })
        .chartSymbolScale(domain: present.map { results[$0] }, range: present.map { resultShapes[$0] })
        .chartXScale(domain: Words.date(from)...Words.date(max(to, from + 1000)))
        .chartYScale(domain: max(1, shortest * 0.7)...(longest * 1.5), type: .log)
        .chartYAxis {
            AxisMarks(position: .leading, values: [1.0, 10, 100, 1000, 10_000, 60_000, 600_000, 3_600_000].filter { $0 >= shortest * 0.7 && $0 <= longest * 1.5 }) { mark in
                AxisGridLine()
                AxisValueLabel { if let ms = mark.as(Double.self) { Text(tick(ms)) } }
            }
        }
        .chartOverlay { proxy in ChartPointer(proxy: proxy, rows: timed, select: select) }
        .accessibilityLabel("Calls by time and duration")
    }
    private func tick(_ ms: Double) -> String {
        ms < 1000 ? "\(Int(ms)) ms" : ms < 60_000 ? "\(Int(ms / 1000)) s" : ms < 3_600_000 ? "\(Int(ms / 60_000)) min" : "\(Int(ms / 3_600_000)) h"
    }
}

/// Finds the call under the pointer. Its own view, so that moving the pointer does not redraw the chart.
private struct ChartPointer: View {
    let proxy: ChartProxy, rows: [CallRow]
    let select: (String) -> Void
    @Local private var pointed: (row: CallRow, at: CGPoint)?

    var body: some View {
        GeometryReader { room in
            let origin = proxy.plotFrame.map { room[$0].origin } ?? .zero
            Color.clear.contentShape(.rect)
                .onContinuousHover { phase in
                    if case .active(let place) = phase { pointed = nearest(place, origin) } else { pointed = nil }
                }
                .onTapGesture(coordinateSpace: .local) { place in if let found = nearest(place, origin) { select(found.row.id) } }
                .overlay(alignment: .topLeading) {
                    if let pointed {
                        Text("\(pointed.row.tool) · \(Words.duration(pointed.row.duration)) · \(Words.plain(pointed.row.status))\n\(HomeFormat.stamp(pointed.row.started))")
                            .font(.caption).padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.regularMaterial, in: .rect(cornerRadius: 6)).fixedSize()
                            .offset(x: min(max(0, pointed.at.x - 90), max(0, room.size.width - 260)), y: max(0, pointed.at.y - 46))
                            .allowsHitTesting(false)
                    }
                }
        }.accessibilityHidden(true)
    }
    private func nearest(_ place: CGPoint, _ origin: CGPoint) -> (row: CallRow, at: CGPoint)? {
        var best: (row: CallRow, at: CGPoint)?, distance: CGFloat = 16
        for row in rows {
            guard let x = proxy.position(forX: Words.date(row.started)), let y = proxy.position(forY: max(1, row.duration)) else { continue }
            let at = CGPoint(x: x + origin.x, y: y + origin.y), away = hypot(at.x - place.x, at.y - place.y)
            if away < distance { best = (row, at); distance = away }
        }
        return best
    }
}
