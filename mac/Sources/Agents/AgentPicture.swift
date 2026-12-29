// The agents by computer, each with its state and how much of its hourly turns are used.
import SwiftUI

struct AgentCard: Identifiable {
    let id: String, name: String, runtime: String, state: String, turns: Int?, limit: Int?, computer: String
    /// This computer's agents open the editor; the others are settings of their own computer.
    let editable: Bool
    var off: Bool { state == "disabled" }
}

struct AgentPicture: View {
    let cards: [AgentCard], selected: String?, select: (String) -> Void

    var body: some View {
        let computers = cards.map(\.computer).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 4) {
                PictureTitle(finding, note: !cards.contains { $0.limit != nil } ? nil : "Bars show turns used this hour against the limit.")
                ForEach(computers, id: \.self) { computer in
                    Text(computer).font(.headline).lineLimit(1).truncationMode(.middle).padding(.top, 14).accessibilityAddTraits(.isHeader)
                    ForEach(cards.filter { $0.computer == computer }) { card in
                        Group {
                            if card.editable { Button { select(card.id) } label: { row(card) }.buttonStyle(.plain).accessibilityAddTraits(selected == card.id ? .isSelected : []) }
                            else { row(card) }
                        }
                        .background(selected == card.id ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 6))
                        Divider()
                    }
                }
            }.padding(16)
        }.accessibilityLabel("Agents by computer")
    }
    private func row(_ card: AgentCard) -> some View {
        let full = card.limit.map { (card.turns ?? 0) >= $0 } == true
        let used = card.turns.map { turns in card.limit.map { "\(turns) of \($0) turns" } ?? "\(Words.many(turns, "turn")), no limit" } ?? "Not saved yet"
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(card.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                Text(card.runtime).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }.frame(minWidth: 90, maxWidth: 200, alignment: .leading)
            StateLabel(card.state.replacingOccurrences(of: " ", with: "_"), label: Words.plain(card.state)).frame(width: 140, alignment: .leading)
            if let limit = card.limit, limit > 0 { CapacityBar(fraction: Double(card.turns ?? 0) / Double(limit), color: card.off ? .markQuiet : full ? .markWaiting : .markNormal) }
            else { Spacer(minLength: 0) }
            Text(used).font(.callout).monospacedDigit().foregroundStyle(.secondary).frame(width: 130, alignment: .trailing).lineLimit(1)
        }
        .padding(.horizontal, 8).padding(.vertical, 6).contentShape(.rect).opacity(card.off ? 0.6 : 1)
        .help("\(card.name), \(card.runtime), \(Words.plain(card.state)), \(used)")
        .accessibilityElement(children: .ignore).accessibilityLabel("\(card.name), \(card.runtime), \(Words.plain(card.state)), \(used)")
    }
    private var finding: String {
        if cards.isEmpty { return "No agents yet" }
        let ready = cards.filter { $0.state == "ready" }.count, busy = cards.filter { $0.state == "busy" }.count, full = cards.filter { $0.state == "turn limit reached" }.count
        let others = [busy > 0 ? "\(busy) busy" : nil, full > 0 ? "\(full) at the turn limit" : nil].compactMap { $0 }
        return "\(ready) of \(Words.many(cards.count, "agent")) ready" + (others.isEmpty ? "" : ", " + others.joined(separator: ", "))
    }
}
