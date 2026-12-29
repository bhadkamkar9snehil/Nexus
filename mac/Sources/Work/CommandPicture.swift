// The commands over time, one lane for each program that started them.
import SwiftUI

struct CommandMark { let id: String, name: String, client: String, status: String, from: Double?, to: Double? }

private extension Mark {
    init(command status: String) {
        switch status {
        case "Running": self = .running
        case "Completed": self = .done
        case "Command failed", "Worker error": self = .failed
        case "Unconfirmed": self = .waiting
        default: self = .quiet
        }
    }
}

struct CommandPicture: View {
    let commands: [CommandMark], selected: String, select: (String) -> Void, pick: (ClosedRange<Double>) -> Void

    var body: some View {
        let now = Date.now.timeIntervalSince1970 * 1000
        let lanes = Dictionary(grouping: commands.filter { $0.from != nil }, by: \.client).sorted { $0.key < $1.key }.map { client, own in
            SpanLane(id: client, title: client, spans: own.map { command in
                let from = command.from ?? now
                return Span(id: command.id, from: from, to: command.to, mark: Mark(command: command.status),
                            label: "\(command.name), \(command.status), " + (command.to.map { "\(Words.time(from)) for \(Words.duration(max(0, $0 - from)))" } ?? "running since \(Words.time(from))"))
            })
        }
        let window = spanWindow(lanes, now: now)
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                PictureTitle(finding)
                MarkLegend(words: [.done: "Completed", .waiting: "Unconfirmed", .quiet: "Cancelled or stopping"])
                SpanChart(lanes: lanes, from: window.from, to: window.to, now: now, selected: selected.isEmpty ? nil : selected, select: select, pick: pick)
                Text("Choose a bar for its details. Drag across the chart to show only that time.").font(.caption).foregroundStyle(.secondary)
            }.padding(16)
        }.accessibilityLabel("Commands over time")
    }
    private var finding: String {
        let running = commands.filter { $0.status == "Running" }.count
        let failed = commands.filter { Mark(command: $0.status) == .failed }.count, unsure = commands.filter { $0.status == "Unconfirmed" }.count
        let parts = [failed > 0 ? "\(failed) failed" : nil, unsure > 0 ? "\(unsure) unconfirmed" : nil, running > 0 ? "\(running) running" : nil].compactMap { $0 }
        return parts.isEmpty ? "\(Words.many(commands.count, "command")), none running or failed" : "Of \(Words.many(commands.count, "command")), " + parts.joined(separator: ", ")
    }
}
