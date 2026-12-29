import SwiftUI

/// One habit as the picture needs it.
struct HabitMark: Identifiable {
    let id: String, title: String, times: Double, avoidable: Double, lost: Double
}

/// The habits with one bar each: the time lost, or the avoidable calls where the time is too short to matter.
struct HabitBars: View {
    let habits: [HabitMark], selected: String?
    let select: (String) -> Void
    @Local private var all = false
    private static let first = 8

    static func byTime(_ habits: [HabitMark]) -> Bool { habits.contains { $0.lost >= 1000 } }
    static func ranked(_ habits: [HabitMark]) -> [HabitMark] {
        let time = byTime(habits)
        return habits.sorted { a, b in
            let left = time ? (a.lost, a.avoidable) : (a.avoidable, a.lost), right = time ? (b.lost, b.avoidable) : (b.avoidable, b.lost)
            return left == right ? a.title < b.title : left > right
        }
    }

    var body: some View {
        let time = Self.byTime(habits), ranked = Self.ranked(habits)
        let most = max(1, ranked.first.map { time ? $0.lost : $0.avoidable } ?? 1)
        VStack(alignment: .leading, spacing: 4) {
            Text(time ? "Time lost" : "Avoidable calls").font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(all ? ranked[...] : ranked.prefix(Self.first)) { habit in
                let calls = "seen \(Words.many(Int(habit.times), "time")), \(Words.many(Int(habit.avoidable), "avoidable call"))"
                let value = time ? Words.duration(habit.lost) : Words.number(habit.avoidable)
                Button { select(habit.id) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(habit.title).lineLimit(1).help(habit.title)
                            Text(calls).font(.caption).foregroundStyle(.secondary).lineLimit(1).layoutPriority(-1)
                            Spacer(minLength: 12)
                            Text(value).monospacedDigit().fixedSize()
                        }
                        GeometryReader { room in
                            Capsule().fill(Color.markNormal).frame(width: max(2, room.size.width * (time ? habit.lost : habit.avoidable) / most))
                        }.frame(height: 6)
                    }
                    .padding(8).contentShape(.rect)
                    .background(Color.accentColor.opacity(habit.id == selected ? 0.14 : 0), in: .rect(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore).accessibilityLabel(habit.title).accessibilityValue("\(Words.duration(habit.lost)) lost, \(calls)")
                .accessibilityAddTraits(habit.id == selected ? [.isButton, .isSelected] : .isButton)
            }
            if ranked.count > Self.first {
                Button(all ? "Show fewer" : "Show all \(ranked.count)") { all.toggle() }.buttonStyle(.link).padding(.leading, 8)
            }
        }
    }
}

/// One figure of this period beside the same figure of the period before.
struct PeriodPair: Identifiable {
    let name: String, now: Double?, before: Double?, write: (Double) -> String
    var id: String { name }
}

struct PeriodComparison: View {
    let pairs: [PeriodPair]
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("This period and the one before").font(.headline).accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 24, alignment: .top)], alignment: .leading, spacing: 12) {
                ForEach(pairs) { pair in
                    let most = max(pair.now ?? 0, pair.before ?? 0, .leastNonzeroMagnitude)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(pair.name).font(.callout)
                        line("Now", pair.now, most, .markNormal, pair.write)
                        line("Before", pair.before, most, .markQuiet, pair.write)
                    }.accessibilityElement(children: .combine)
                }
            }
        }
    }
    private func line(_ label: String, _ value: Double?, _ most: Double, _ color: Color, _ write: (Double) -> String) -> some View {
        HStack(spacing: 8) {
            Text(label).foregroundStyle(.secondary).frame(width: 44, alignment: .leading)
            GeometryReader { room in
                Capsule().fill(color).frame(width: (value ?? 0) > 0 ? max(2, room.size.width * (value ?? 0) / most) : 0)
            }.frame(height: 6)
            Text(value.map(write) ?? "—").monospacedDigit().frame(width: 52, alignment: .trailing)
        }.font(.caption)
    }
}
