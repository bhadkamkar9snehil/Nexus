import SwiftUI

private let whoWidth: CGFloat = 180, endWidth: CGFloat = 130, shownLanes = 6

/// One lane per agent, all on the same clock. Only failed calls stand out, on top of their bar.
struct AgentTimeline: View {
    let runs: [Run], registered: [String], now: Milliseconds, loading: Bool, failure: String?
    @Environment(Router.self) private var router

    var body: some View {
        // A new minute moves the clock; the bars do not have to follow every few seconds.
        let at = (now / 60_000).rounded(.up) * 60_000, from = timelineStart(runs, now: at)
        let lanes = AgentLane.all(runs.filter { $0.started >= from }, registered: registered)
        let counts = lanes.prefix(shownLanes).map { laneCounts($0.runs, from: from, to: at) }
        let most = max(1, counts.flatMap { $0.map(\.all) }.max() ?? 1)
        let yesterday = !Calendar.current.isDate(Words.date(from), inSameDayAs: Words.date(now))
        let title = from == at - 86_400_000 ? "Last 24 hours" : "Since " + (yesterday ? "yesterday, " : "") + Words.date(from).formatted(.dateTime.hour().minute())
        Panel(title, padded: false) {
            if lanes.isEmpty { nothing } else {
                VStack(alignment: .leading, spacing: 0) {
                    ViewThatFits(in: .horizontal) {
                        grid(lanes, counts, most, from, at, wide: true).frame(minWidth: 560, idealWidth: 560)
                        grid(lanes, counts, most, from, at, wide: false)
                    }
                    if lanes.count > shownLanes {
                        Button("\(lanes.count - shownLanes) more") { router.open(.activity, "calls") }.buttonStyle(.link).padding(10)
                    }
                }
            }
        } accessory: {
            Button("All calls") { router.open(.activity, "calls") }.buttonStyle(.link)
        }
    }

    @ViewBuilder private var nothing: some View {
        if loading { HomePlaceholder().frame(height: 200) } else if let failure { Empty(failure) } else {
            VStack(spacing: 6) {
                Text("No agent is connected yet. Each agent gets a line here, with its calls over the day.").foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("See how to connect one") { router.open(.settings, "guide") }.buttonStyle(.link)
            }.frame(maxWidth: .infinity).padding(24)
        }
    }

    /// The hour lines behind the lanes, with "Now" at the right edge.
    private func grid(_ lanes: [AgentLane], _ counts: [[LaneBin]], _ most: Int, _ from: Milliseconds, _ to: Milliseconds, wide: Bool) -> some View {
        VStack(spacing: 0) {
            if wide { hours(from, to).frame(height: 24) }
            ForEach(Array(lanes.prefix(shownLanes).enumerated()), id: \.element.id) { index, lane in
                LaneLine(lane: lane, counts: counts[index], most: most, from: from, to: to, now: now, wide: wide) {
                    if lane.runs.isEmpty { router.open(.agents, "agents") } else { router.open(.activity, "calls", lane.client) }
                }
                if index < min(lanes.count, shownLanes) - 1 { Divider() }
            }
        }
        .background(alignment: .topLeading) {
            if wide {
                Canvas { context, size in
                    let left = 12 + whoWidth + 12, width = size.width - left - endWidth - 24
                    for tick in HourTick.all(from: from, to: to) {
                        let x = left + width * tick.x
                        context.stroke(Path { $0.move(to: .init(x: x, y: 4)); $0.addLine(to: .init(x: x, y: size.height - 4)) }, with: .color(.secondary.opacity(0.22)))
                    }
                    let end = left + width
                    context.stroke(Path { $0.move(to: .init(x: end, y: 4)); $0.addLine(to: .init(x: end, y: size.height - 4)) }, with: .style(.tint), lineWidth: 1.5)
                }.accessibilityHidden(true)
            }
        }
    }
    private func hours(_ from: Milliseconds, _ to: Milliseconds) -> some View {
        GeometryReader { room in
            let left = 12 + whoWidth + 12, width = room.size.width - left - endWidth - 24
            ForEach(HourTick.all(from: from, to: to)) { tick in
                Text(tick.label).font(.caption2).foregroundStyle(.secondary).fixedSize().offset(x: left + width * tick.x + 4, y: 6)
            }
            Text("Now").font(.caption2.bold()).foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 1)
                .background(.tint, in: .capsule).fixedSize().position(x: left + width, y: 12)
        }.accessibilityHidden(true)
    }
}

private struct LaneLine: View {
    let lane: AgentLane, counts: [LaneBin], most: Int, from: Milliseconds, to: Milliseconds, now: Milliseconds, wide: Bool
    let open: () -> Void
    @Local private var hovered = false

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                HStack(spacing: 10) {
                    Image(systemName: lane.remote ? "desktopcomputer" : "sparkles").foregroundStyle(.secondary).frame(width: 18).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(lane.name).fontWeight(.medium).foregroundStyle(lane.runs.isEmpty ? Color.secondary : Color.primary)
                        Text(note).font(.caption).foregroundStyle(.secondary)
                    }.lineLimit(1).truncationMode(.middle)
                }.frame(width: wide ? whoWidth : nil, alignment: .leading).help(lane.name + ": " + note)
                if wide { LaneTrack(counts: counts, most: most, from: from, to: to) } else { Spacer(minLength: 0) }
                VStack(alignment: .trailing, spacing: 1) {
                    if !lane.runs.isEmpty {
                        if lane.active(now) { StateLabel("running", label: "Working now") } else { Text(Words.moment(lane.last, now: Words.date(now))).font(.callout) }
                        Text(Words.many(lane.runs.count, "call") + (lane.failed > 0 ? ", \(lane.failed) failed" : "")).font(.caption).foregroundStyle(.secondary)
                    }
                }.monospacedDigit().lineLimit(1).frame(width: wide ? endWidth : nil, alignment: .trailing)
            }
            .padding(.horizontal, 12).padding(.vertical, 8).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .background(hovered ? Color.group : .clear)
        .onHover { hovered = $0 }
        .accessibilityElement(children: .combine)
    }
    private var note: String { lane.running.map { Words.tool($0.tool) } ?? (lane.runs.isEmpty ? "Connected, no calls" : lane.about) }
}

/// Calls over time as bars; hovering a bar says when it was and how many calls it holds.
struct LaneTrack: View {
    let counts: [LaneBin], most: Int, from: Milliseconds, to: Milliseconds
    @Local private var pointed: Int?

    var body: some View {
        GeometryReader { room in
            Canvas { context, size in
                let width = size.width / Double(counts.count)
                for (index, bin) in counts.enumerated() where bin.all > 0 {
                    let height = max(4, (Double(bin.all) / Double(most)).squareRoot() * (size.height - 1))
                    let bad = bin.bad > 0 ? max(3, height * Double(bin.bad) / Double(bin.all)) : 0
                    let x = Double(index) * width + width * 0.1, wide = max(1, width * 0.8)
                    context.fill(Path(CGRect(x: x, y: size.height - height, width: wide, height: height)), with: .style(.tint.opacity(index == pointed ? 0.9 : 0.55)))
                    if bad > 0 { context.fill(Path(CGRect(x: x, y: size.height - height, width: wide, height: bad)), with: .color(.red)) }
                }
                context.fill(Path(CGRect(x: 0, y: size.height - 1, width: size.width, height: 1)), with: .color(.secondary.opacity(0.3)))
            }
            .contentShape(.rect)
            .onContinuousHover { phase in
                if case .active(let place) = phase {
                    let index = max(0, min(counts.count - 1, Int(place.x / max(1, room.size.width) * Double(counts.count))))
                    pointed = counts[index].all > 0 ? index : nil
                } else { pointed = nil }
            }
            .overlay(alignment: .topLeading) {
                if let pointed {
                    Text(tip(pointed)).font(.caption).padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.regularMaterial, in: .rect(cornerRadius: 5)).fixedSize()
                        .offset(x: min(max(0, room.size.width * Double(pointed) / Double(counts.count) - 60), max(0, room.size.width - 170)), y: -8)
                        .allowsHitTesting(false)
                }
            }
        }
        .frame(height: 28).accessibilityHidden(true)
    }
    private func tip(_ index: Int) -> String {
        let bin = counts[index], at = from + Double(index) * (to - from) / Double(counts.count)
        return Words.date(at).formatted(.dateTime.hour().minute()) + ": " + Words.many(bin.all, "call") + (bin.bad > 0 ? ", \(bin.bad) failed" : "")
    }
}
