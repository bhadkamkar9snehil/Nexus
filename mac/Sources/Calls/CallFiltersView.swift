import SwiftUI

/// The filters most visits do not need, and a timeline on which a range of time can be dragged.
struct CallAdvancedFilters: View {
    @Binding var filter: CallFilter
    let runs: [Run], now: Milliseconds, start: Milliseconds, end: Milliseconds, window: ClosedRange<Milliseconds>
    let timeline: Bool // the picture has its own

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), spacing: 8)], alignment: .leading, spacing: 8) {
                choice("Backend", "All backends", $filter.backend, \.backend)
                choice("Session", "All sessions", $filter.session, \.session)
                choice("MCP client", "All MCP clients", $filter.client, \.client)
                choice("Tool filter", "All tools", $filter.tool) { $0.tool }
                number("Least seconds", $filter.least)
                number("Most seconds", $filter.most)
                number("Least steps", $filter.steps)
                number("Least Jev calls", $filter.decisions)
            }
            if timeline {
                HStack {
                    let sameDay = Calendar.current.isDate(Words.date(window.lowerBound), inSameDayAs: Words.date(window.upperBound))
                    Text("\(HomeFormat.stamp(window.lowerBound)) – \(sameDay ? HomeFormat.clock(window.upperBound) : HomeFormat.stamp(window.upperBound)) · \(Words.duration(window.upperBound - window.lowerBound))")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    Spacer()
                    if filter.range != 0...100 { Button("Reset range") { filter.range = 0...100 }.buttonStyle(.borderless).controlSize(.small) }
                }.frame(minHeight: 18)
                CallRangeTimeline(filter: $filter, runs: runs, now: now, start: start, end: end)
            }
        }
        .padding(.horizontal, 12).padding(.bottom, 8)
        .accessibilityElement(children: .contain).accessibilityLabel("Advanced call filters")
    }
    private func choice(_ label: String, _ all: String, _ value: Binding<String>, _ read: (Run) -> String?) -> some View {
        let options = Set(runs.compactMap(read).filter { !$0.isEmpty }).sorted()
        return Picker(label, selection: value) {
            Text(all).tag("")
            ForEach(options, id: \.self) { Text($0).tag($0) }
        }.labelsHidden().frame(maxWidth: .infinity).accessibilityLabel(label)
    }
    private func number(_ label: String, _ value: Binding<String>) -> some View {
        TextField(label, text: Binding(get: { value.wrappedValue }, set: { value.wrappedValue = $0.filter { $0.isNumber || $0 == "." } }))
            .textFieldStyle(.roundedBorder).accessibilityLabel(label)
    }
}

/// All calls in the period, one lane per kind; dragging chooses a part of it.
private struct CallRangeTimeline: View {
    @Binding var filter: CallFilter
    let runs: [Run], now: Milliseconds, start: Milliseconds, end: Milliseconds
    @Local private var anchor: Double?

    var body: some View {
        GeometryReader { room in
            Canvas { context, size in
                for part in 0...4 {
                    let x = size.width * Double(part) / 4
                    context.stroke(Path { $0.move(to: .init(x: x, y: 0)); $0.addLine(to: .init(x: x, y: size.height)) }, with: .color(.secondary.opacity(0.25)))
                }
                let span = max(1, end - start)
                for run in runs {
                    let lane = max(0, callKinds.firstIndex(of: Words.group(run.tool)) ?? 0)
                    let box = CGRect(x: size.width * (run.started - start) / span, y: 2 + Double(lane) * (size.height - 4) / Double(callKinds.count),
                                     width: max(2, size.width * (run.duration(at: now) ?? 0) / span), height: max(2, (size.height - 4) / Double(callKinds.count) - 1))
                    context.fill(Path(box), with: .color(HomeFormat.color(run.shownStatus).opacity(filter.matches(run, at: now) ? 1 : 0.2)))
                }
                let low = size.width * filter.range.lowerBound / 100, high = size.width * filter.range.upperBound / 100
                context.fill(Path(CGRect(x: 0, y: 0, width: low, height: size.height)), with: .color(.primary.opacity(0.09)))
                context.fill(Path(CGRect(x: high, y: 0, width: size.width - high, height: size.height)), with: .color(.primary.opacity(0.09)))
                context.stroke(Path(CGRect(x: low + 1, y: 1, width: max(0, high - low - 2), height: size.height - 2)), with: .color(.primary.opacity(0.65)), lineWidth: 1.5)
            }
            .contentShape(.rect)
            .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                let here = percent(drag.location.x, room.size.width), from = anchor ?? percent(drag.startLocation.x, room.size.width)
                anchor = from
                filter.range = min(here, from)...max(here, from)
            }.onEnded { drag in
                // A click without a drag means the whole period again.
                if abs(percent(drag.location.x, room.size.width) - (anchor ?? 0)) < 0.3 { filter.range = 0...100 }
                anchor = nil
            })
        }
        .frame(height: 44).background(Color.group, in: .rect(cornerRadius: 6))
        .accessibilityElement().accessibilityLabel("Call timeline; drag to select a time range")
        .accessibilityValue("\(Int(filter.range.lowerBound)) to \(Int(filter.range.upperBound)) percent")
        .accessibilityAdjustableAction { direction in
            let step = direction == .increment ? 10.0 : -10.0
            filter.range = max(0, min(90, filter.range.lowerBound + step))...filter.range.upperBound
        }
    }
    private func percent(_ x: CGFloat, _ width: CGFloat) -> Double { max(0, min(100, x / max(1, width) * 100)) }
}
