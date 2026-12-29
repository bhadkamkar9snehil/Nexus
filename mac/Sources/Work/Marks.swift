// What every picture on the Work and Agents pages shares: what a state looks like, its legend, a bar and a placeholder.
import SwiftUI

/// Colour and symbol of a mark; the symbol and the words mean the colour is never alone.
enum Mark: CaseIterable {
    case running, waiting, failed, done, quiet
    init(state: String) {
        switch state {
        case "running", "dispatching", "working": self = .running
        case "failed", "rejected", "error": self = .failed
        case "approval", "review", "uncertain", "unconfirmed", "blocked", "delivery_unknown", "ci_wait", "attention": self = .waiting
        case "accepted", "completed": self = .done
        default: self = .quiet
        }
    }
    var color: Color { switch self { case .running: .markActive; case .waiting: .markWaiting; case .failed: .markFailed; case .done: .markNormal; case .quiet: .markQuiet } }
    var symbol: String { switch self { case .running: "play.fill"; case .waiting: "exclamationmark"; case .failed: "xmark"; case .done: "checkmark"; case .quiet: "minus" } }
    var word: String { switch self { case .running: "Running"; case .waiting: "Needs you"; case .failed: "Failed"; case .done: "Done"; case .quiet: "Waiting or stopped" } }
}

/// The marks in words, for the ones a picture uses.
struct MarkLegend: View {
    var marks: [Mark] = Mark.allCases
    var words: [Mark: String] = [:]
    var body: some View {
        ChipFlow(spacing: 14) {
            ForEach(marks, id: \.self) { mark in
                HStack(spacing: 4) {
                    Image(systemName: mark.symbol).font(.system(size: 8, weight: .bold)).frame(width: 14, height: 14).background(mark.color.opacity(0.35), in: .rect(cornerRadius: 3))
                    Text(words[mark] ?? mark.word)
                }.accessibilityElement(children: .combine)
            }
        }.font(.caption).foregroundStyle(.secondary)
    }
}

/// How much of a limit or of the largest value is used. Always sits beside the numbers in words.
struct CapacityBar: View {
    let fraction: Double
    var color = Color.markNormal
    var body: some View {
        GeometryReader { space in
            Capsule().fill(Color.primary.opacity(0.08))
                .overlay(alignment: .leading) { Capsule().fill(color).frame(width: fraction > 0 ? max(4, space.size.width * min(1, fraction)) : 0) }
        }.frame(height: 6).accessibilityHidden(true)
    }
}

/// Loading keeps the shape of what comes.
struct Skeleton: View {
    let label: String
    var rows = 6
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(0..<rows, id: \.self) { index in
                VStack(alignment: .leading, spacing: 3) {
                    Text(String(repeating: "m", count: 18 + index % 3 * 6))
                    Text(String(repeating: "m", count: 12)).font(.caption)
                }
            }
        }
        .redacted(reason: .placeholder).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore).accessibilityLabel(label)
    }
}

/// "5 min. ago", for the age of a thing.
func ago(_ time: Milliseconds) -> String { Words.date(time).formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated)) }
