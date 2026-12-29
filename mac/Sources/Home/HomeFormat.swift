import SwiftUI

/// Moments and figures the way the pages of Home write them.
enum HomeFormat {
    static func clock(_ at: Milliseconds) -> String { Words.date(at).formatted(.dateTime.hour().minute().second()) }
    static func stamp(_ at: Milliseconds) -> String { Words.date(at).formatted(.dateTime.day().month(.abbreviated).hour().minute().second()) }
    static func nowMs() -> Milliseconds { Date.now.timeIntervalSince1970 * 1000 }
    static func bytes(_ value: Double?) -> String? { value.map { Words.number($0) + " B" } }
    static func span(_ ms: Double?) -> String? { ms.map(Words.duration) }
    static func yes(_ value: Bool?) -> String? { value.map { $0 ? "Yes" : "No" } }
    static func color(_ state: String) -> Color {
        let tone = Words.tone(state)
        return tone == .plain ? Color.secondary : tone.color
    }
}

extension Run {
    /// How long the call took, or has taken so far while it runs. Unknown stays unknown.
    func duration(at now: Milliseconds) -> Double? { ms.map { max(0, $0) } ?? (shownStatus == "running" ? max(0, now - started) : nil) }
}

/// Where the calls of one piece of work sit on one clock.
struct RunAxis {
    let start: Milliseconds, end: Milliseconds
    var span: Milliseconds { max(1, end - start) }
    init(_ runs: [Run], now: Milliseconds = HomeFormat.nowMs()) {
        start = runs.map(\.started).min() ?? 0
        let first = start
        end = runs.reduce(first) { max($0, $1.started + ($1.duration(at: now) ?? 0)) }
    }
}

struct RunTimingBar: View {
    let run: Run, axis: RunAxis
    var now = HomeFormat.nowMs()
    var body: some View {
        GeometryReader { room in
            Capsule().fill(Color.group)
            if let ms = run.duration(at: now) {
                Capsule().fill(HomeFormat.color(run.shownStatus))
                    .frame(width: max(2, room.size.width * ms / axis.span))
                    .offset(x: room.size.width * (run.started - axis.start) / axis.span)
            }
        }.frame(height: 5).clipped().accessibilityHidden(true)
    }
}

/// Label at the left, value at the right; rows without a value are left out. Labels may repeat, unlike in `Facts`.
struct CallFacts: View {
    let rows: [(String, String?)]
    init(_ rows: [(String, String?)]) { self.rows = rows }
    var body: some View {
        let shown = rows.filter { $0.1?.isEmpty == false }
        VStack(spacing: 0) {
            ForEach(shown.indices, id: \.self) { index in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(shown[index].0).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Text(shown[index].1 ?? "").monospacedDigit().multilineTextAlignment(.trailing).textSelection(.enabled)
                }.padding(.vertical, 4).accessibilityElement(children: .combine)
                Divider()
            }
        }.font(.callout)
    }
}

/// A list with the details of the chosen entry: beside it, or above it when the window is narrow.
struct HomeSplit<Main: View, Detail: View>: View {
    let showsDetail: Bool
    @ViewBuilder let main: () -> Main
    @ViewBuilder let detail: () -> Detail
    var body: some View {
        if showsDetail {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 20) {
                    main().frame(minWidth: 400, idealWidth: 400, maxWidth: .infinity)
                    detail().frame(width: 320)
                }
                VStack(alignment: .leading, spacing: 20) { detail(); main() }
            }
        } else { main() }
    }
}

/// The one way to close a details column.
struct HomeClose: View {
    let close: () -> Void
    var body: some View {
        Button("Close details", systemImage: "xmark", action: close).labelStyle(.iconOnly).buttonStyle(.borderless).help("Close details")
    }
}

/// Room a table takes for this many rows, so that it can sit in a page that scrolls.
func homeTableHeight(_ rows: Int, row: CGFloat = 24) -> CGFloat { CGFloat(min(max(rows, 1), 14)) * row + 34 }
