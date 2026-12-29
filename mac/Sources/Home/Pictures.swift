import SwiftUI

/// A name inside a sentence; a very long one must not fill the title.
func named(_ name: String) -> String { name.count > 56 ? name.prefix(55).trimmingCharacters(in: .whitespaces) + "…" : name }

/// The shape of a page before its first answer.
struct HomePlaceholder: View {
    let label: String
    init(_ label: String = "Loading…") { self.label = label }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("A sentence about what was found").font(.title3.weight(.semibold))
            RoundedRectangle(cornerRadius: 8).fill(Color.group).frame(height: 120)
            ForEach(0..<3, id: \.self) { _ in Text("One line of the list that will be here") }
        }
        .redacted(reason: .placeholder)
        .padding(20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore).accessibilityLabel(label)
    }
}

/// How many calls each moment of the period holds; dragging across it chooses a part, a click all of it again.
struct TimeStrip: View {
    @Binding var range: ClosedRange<Double>
    let runs: [Run], start: Milliseconds, end: Milliseconds
    @Local private var anchor: Double?

    var body: some View {
        let counts = laneCounts(runs, from: start, to: end)
        VStack(alignment: .leading, spacing: 4) {
            GeometryReader { room in
                LaneTrack(counts: counts, most: max(1, counts.map(\.all).max() ?? 1), from: start, to: end)
                    .overlay { if range != 0...100 { selection(room.size) } }
                    .contentShape(.rect)
                    .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                        let here = percent(drag.location.x, room.size.width), from = anchor ?? percent(drag.startLocation.x, room.size.width)
                        anchor = from
                        range = min(here, from)...max(here, from)
                    }.onEnded { drag in
                        if abs(percent(drag.location.x, room.size.width) - (anchor ?? 0)) < 0.3 { range = 0...100 }
                        anchor = nil
                    })
            }
            .frame(height: 28)
            HStack {
                Text(HomeFormat.stamp(start)); Spacer()
                if range == 0...100 { Text("Drag across the bars to choose a time span") } else { Button("Reset range") { range = 0...100 }.buttonStyle(.link) }
                Spacer(); Text(HomeFormat.stamp(end))
            }.font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityRepresentation {
            Slider(value: Binding(get: { range.lowerBound }, set: { range = min($0, range.upperBound - 1)...range.upperBound }), in: 0...99, step: 10) { Text("Start of the time span, in percent") }
            if range != 0...100 { Button("Reset range") { range = 0...100 } }
        }
    }
    /// What is left out is dimmed.
    private func selection(_ size: CGSize) -> some View {
        let low = size.width * range.lowerBound / 100, high = size.width * range.upperBound / 100
        return Canvas { context, size in
            context.fill(Path(CGRect(x: 0, y: 0, width: low, height: size.height)), with: .color(.primary.opacity(0.1)))
            context.fill(Path(CGRect(x: high, y: 0, width: size.width - high, height: size.height)), with: .color(.primary.opacity(0.1)))
        }.allowsHitTesting(false)
    }
    private func percent(_ x: CGFloat, _ width: CGFloat) -> Double { max(0, min(100, x / max(1, width) * 100)) }
}
