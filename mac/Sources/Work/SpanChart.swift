// Things on one clock, one lane for each agent or rule. A bar lasts from start to end, a point happened at one time.
import SwiftUI

struct Span: Identifiable, Equatable {
    var id: String, from: Double, to: Double?, mark: Mark, label: String
    /// Planned and not happened yet.
    var planned = false
}
struct SpanLane: Identifiable, Equatable { var id: String, title: String, note = "", spans: [Span] }

struct SpanChart: View {
    let lanes: [SpanLane], from: Double, to: Double, now: Double, selected: String?
    let select: (String) -> Void
    /// Given when dragging across the chart picks a time span.
    var pick: ((ClosedRange<Double>) -> Void)?
    @Local private var drag: ClosedRange<CGFloat>?

    private static let names: CGFloat = 170, row: CGFloat = 18, barHeight: CGFloat = 14

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            axis.padding(.leading, Self.names)
            ForEach(lanes) { lane in
                let stacked = Self.stack(lane.spans, now: now, close: (to - from) / 60)
                HStack(alignment: .top, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(lane.title).font(.callout).lineLimit(1).truncationMode(.middle).help(lane.title)
                        if !lane.note.isEmpty { Text(lane.note).font(.caption2).foregroundStyle(.secondary).lineLimit(1).help(lane.note) }
                    }.padding(.trailing, 8).frame(width: Self.names, alignment: .leading)
                    plot(stacked.placed, height: CGFloat(stacked.rows) * Self.row)
                }
                .padding(.vertical, 6).accessibilityElement(children: .contain).accessibilityLabel(lane.title)
                Divider()
            }
        }
    }

    private func x(_ time: Double, _ width: CGFloat) -> CGFloat { width * CGFloat((min(max(time, from), to) - from) / max(1, to - from)) }

    private func plot(_ placed: [(span: Span, row: Int)], height: CGFloat) -> some View {
        GeometryReader { space in
            let width = space.size.width
            ZStack(alignment: .topLeading) {
                Color.clear.contentShape(.rect).gesture(picking(width))
                if now > from, now < to { Rectangle().fill(Color.secondary.opacity(0.5)).frame(width: 1).offset(x: x(now, width)).accessibilityHidden(true) }
                ForEach(placed, id: \.span.id) { item in mark(item.span, width).offset(y: CGFloat(item.row) * Self.row + 2) }
                if let drag { Rectangle().fill(Color.accentColor.opacity(0.15)).frame(width: drag.upperBound - drag.lowerBound).offset(x: drag.lowerBound).allowsHitTesting(false) }
            }
        }.frame(height: height)
    }

    private func mark(_ span: Span, _ width: CGFloat) -> some View {
        let start = x(span.from, width), point = span.to == span.from
        let length = point ? Self.barHeight : max(Self.barHeight, x(span.to ?? now, width) - start)
        return Button { select(span.id) } label: {
            Image(systemName: span.planned ? "clock" : span.mark.symbol).font(.system(size: 8, weight: .bold))
                .frame(width: length, height: Self.barHeight)
                .background(span.planned ? Color.clear : span.mark.color.opacity(0.45), in: .rect(cornerRadius: point ? 7 : 3))
                .overlay { RoundedRectangle(cornerRadius: point ? 7 : 3).strokeBorder(selected == span.id ? Color.accentColor : span.planned ? span.mark.color : .clear, style: StrokeStyle(lineWidth: selected == span.id ? 2 : 1, dash: span.planned && selected != span.id ? [3, 2] : [])) }
                .contentShape(.rect)
        }
        .buttonStyle(.plain).help(span.label).accessibilityLabel(span.label).accessibilityAddTraits(selected == span.id ? .isSelected : [])
        .offset(x: min(point ? max(0, start - length / 2) : start, max(0, width - length)))
    }

    private func picking(_ width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { value in
                guard pick != nil else { return }
                let a = min(max(value.startLocation.x, 0), width), b = min(max(value.location.x, 0), width)
                drag = min(a, b)...max(a, b)
            }
            .onEnded { _ in
                if let drag, width > 0 { pick?(time(drag.lowerBound / width)...time(drag.upperBound / width)) }
                drag = nil
            }
    }
    private func time(_ part: CGFloat) -> Double { from + Double(part) * (to - from) }

    /// Times along the top; the date is added when the chart covers more than a day.
    private var axis: some View {
        let long = to - from > 90_000_000
        return GeometryReader { space in
            let count = max(2, min(8, Int(space.size.width / 110)))
            ForEach(0..<count, id: \.self) { index in
                let part = Double(index) / Double(count)
                let date = Words.date(from + part * (to - from))
                Text(long ? date.formatted(.dateTime.day().month(.abbreviated).hour()) : date.formatted(.dateTime.hour().minute()))
                    .font(.caption2).monospacedDigit().foregroundStyle(.secondary).fixedSize().offset(x: space.size.width * part)
            }
        }.frame(height: 16).accessibilityHidden(true)
    }

    /// Spans that overlap go onto rows of their own.
    private static func stack(_ spans: [Span], now: Double, close: Double) -> (placed: [(span: Span, row: Int)], rows: Int) {
        var ends: [Double] = []
        let placed = spans.sorted { $0.from < $1.from }.map { span -> (span: Span, row: Int) in
            let end = max(span.to ?? now, span.from + close)
            if let row = ends.firstIndex(where: { $0 <= span.from }) { ends[row] = end; return (span, row) }
            ends.append(end)
            return (span, ends.count - 1)
        }
        return (placed, max(1, ends.count))
    }
}

/// The times a set of spans covers, ending at now.
func spanWindow(_ lanes: [SpanLane], now: Double) -> (from: Double, to: Double) {
    let spans = lanes.flatMap(\.spans)
    let first = spans.map(\.from).min() ?? now - 3_600_000, last = max(now, spans.map { $0.to ?? now }.max() ?? now)
    let from = min(first, last - 900_000)
    return (from, last + (last - from) * 0.03)
}

/// Says which time span is picked and takes it away again.
struct PickedSpan: View {
    let span: ClosedRange<Double>
    let clear: () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Text("Only \(Words.time(span.lowerBound)) to \(Words.time(span.upperBound))").font(.callout).monospacedDigit()
            Button("Show all times", action: clear)
        }
    }
}
