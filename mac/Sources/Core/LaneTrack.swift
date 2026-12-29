import SwiftUI

struct LaneBin { var all = 0, bad = 0 }
let laneBins = 96
func laneCounts(_ runs: [Run], from: Milliseconds, to now: Milliseconds) -> [LaneBin] {
    var bins = Array(repeating: LaneBin(), count: laneBins)
    for run in runs where run.started >= from {
        let index = max(0, min(laneBins - 1, Int((run.started - from) / (now - from) * Double(laneBins))))
        bins[index].all += 1
        if run.failed { bins[index].bad += 1 }
    }
    return bins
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
