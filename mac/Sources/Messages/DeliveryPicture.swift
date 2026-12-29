// The picture of the delivery view: how many messages, by day or by agent, and how they ended.
import Charts
import SwiftUI

enum DeliveryResult: String, CaseIterable {
    case done = "Done", waiting = "Waiting or unclear", failed = "Failed", cancelled = "Cancelled"
    init(_ state: String?) {
        switch state {
        case "delivered", "stored", "legacy-http", "processed", "completed", "done": self = .done
        case "failed", "expired", "rejected", "error": self = .failed
        case "cancelled": self = .cancelled
        default: self = .waiting
        }
    }
    var color: Color {
        switch self { case .done: .markNormal; case .waiting: .markWaiting; case .failed: .markFailed; case .cancelled: .markQuiet }
    }
}

/// `count` messages of one day or agent that ended the same way.
struct DeliveryMark { var group: String, result: DeliveryResult, count: Int }

/// One bar for each day or agent. A click on a bar, or on its name, selects it.
struct DeliveryChart: View {
    let marks: [DeliveryMark]
    @Binding var selected: String?

    var body: some View {
        // Added up first: one mark for each group and result, however many records there are.
        var groups: [String] = [], totals: [String: [DeliveryResult: Int]] = [:]
        for mark in marks {
            if totals[mark.group] == nil { groups.append(mark.group) }
            totals[mark.group, default: [:]][mark.result, default: 0] += mark.count
        }
        let shown = Array(groups.prefix(14))
        let used = DeliveryResult.allCases.filter { result in shown.contains { totals[$0]?[result] != nil } }
        // Room after the longest bar, so that its end and the last number on the scale are seen.
        let longest = shown.map { totals[$0]?.values.reduce(0, +) ?? 0 }.max() ?? 0
        return VStack(alignment: .leading, spacing: 4) {
            Chart {
                ForEach(shown, id: \.self) { group in
                    ForEach(used, id: \.self) { result in
                        if let count = totals[group]?[result], count > 0 {
                            BarMark(x: .value("Messages", count), y: .value("Group", group), height: .fixed(18))
                                .foregroundStyle(by: .value("Result", result.rawValue))
                                .opacity(selected == nil || selected == group ? 1 : 0.4)
                                .accessibilityLabel("\(group), \(result.rawValue)")
                                .accessibilityValue(Words.many(count, "message"))
                        }
                    }
                }
            }
            .chartForegroundStyleScale(domain: used.map(\.rawValue), range: used.map(\.color))
            .chartYScale(domain: shown)
            .chartXScale(domain: 0...(longest + max(1, longest / 8)))
            .chartXAxis { AxisMarks(values: .automatic(desiredCount: 5)) { value in AxisGridLine(); if let count = value.as(Int.self) { AxisValueLabel("\(count)") } } }
            .chartYAxis { AxisMarks(preset: .aligned, position: .leading) { value in AxisValueLabel(centered: true) { if let name = value.as(String.self) { Text(name).lineLimit(1).frame(maxWidth: 160, alignment: .trailing) } } } }
            .chartOverlay { proxy in
                GeometryReader { area in
                    Color.clear.contentShape(Rectangle()).onTapGesture { point in
                        guard let frame = proxy.plotFrame.map({ area[$0] }), let group: String = proxy.value(atY: point.y - frame.minY) else { return }
                        selected = selected == group ? nil : group
                    }
                }
            }
            .frame(height: CGFloat(shown.count) * 30 + 52)
            if groups.count > shown.count { Text("\(groups.count - shown.count) more are in the list.").font(.caption).foregroundStyle(.secondary) }
        }
        .padding(14)
        .background(Color.group, in: .rect(cornerRadius: 12))
    }
}
