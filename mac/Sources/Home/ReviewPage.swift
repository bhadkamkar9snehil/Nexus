import SwiftUI

private struct ReviewReport: Decodable, Sendable {
    struct Totals: Decodable, Sendable { var calls: Double?, error_percent: Double?, avoidable_percent: Double?, answer_tokens: Double? }
    struct Trend: Decodable, Sendable { var verdict: String?, previous: Totals? }
    struct Example: Decodable, Sendable { var trace_id: String?, tool: String?, at: Double? }
    struct Finding: Decodable, Identifiable, Sendable {
        var id: String, title: String, fix: String?, count: Double?, wasted_calls: Double?, wasted_ms: Double?, wasted_tokens: Double?
        var tools: [String]?, clients: [String]?, last_at: Double?, examples: [Example]?
        var times: Double { count ?? 0 }
        var avoidable: Double { wasted_calls ?? 0 }
        var lost: Double { wasted_ms ?? 0 }
    }
    struct Client: Decodable, Sendable { var name: String }
    var summary: Totals?, trend: Trend?, findings: [Finding]?, clients: [Client]?
}

/// The same review agents get from nexus_review.
struct ReviewPage: View {
    let hours: String, showing: Showing
    @Local private var client = ""
    @Local private var clients: [String] = []

    var body: some View {
        let path = "/api/review?hours=" + hours + (client.isEmpty ? "" : "&client=" + API.part(client))
        ReviewContent(showing: showing, feed: .at(path), client: $client, clients: $clients).id(path)
    }
}

/// One period and client of the review; a new choice is a new view, so it follows the right feed.
private struct ReviewContent: View {
    let showing: Showing
    let feed: Feed<ReviewReport>
    @Binding var client: String
    @Binding var clients: [String]
    @Environment(Router.self) private var router
    @Local private var selected: String?
    @Local private var order: [KeyPathComparator<ReviewReport.Finding>] = []
    private let stale = "The review is not answering. Anything shown is the last one received."

    var body: some View {
        Group {
            if let data = feed.value { report(data) }
            else if feed.error == nil { HomePlaceholder("Reading the run log…") }
            else { Empty("The review is not answering. Nexus keeps trying.", symbol: "exclamationmark.triangle") }
        }
        .following(feed)
        .onChange(of: feed.value?.clients?.map(\.name), initial: true) { _, names in
            if client.isEmpty, let names { clients = names }
        }
    }

    private func report(_ data: ReviewReport) -> some View {
        var findings = data.findings ?? []
        findings.sort(using: order)
        // The list opens on its first habit; in the picture a click opens one.
        let finding = findings.first { $0.id == selected } ?? (showing == .list ? findings.first : nil)
        return ScrollPage {
            if feed.error != nil { Text(stale).font(.callout).foregroundStyle(Color.warningText) }
            if showing == .list {
                Text(periods(data)).font(.callout).monospacedDigit().foregroundStyle(.secondary)
                HomeSplit(showsDetail: true) { list(data, findings, finding) } detail: { detail(finding) }
            } else {
                PictureTitle(sentence(findings), note: note(data))
                HomeSplit(showsDetail: finding != nil) { picture(data, findings) } detail: { detail(finding) }
            }
        }
    }

    private func picture(_ data: ReviewReport, _ findings: [ReviewReport.Finding]) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            clientPicker
            if findings.isEmpty {
                Text("Habits that waste calls or time appear here as bars, with how to avoid each.").font(.callout).foregroundStyle(.secondary)
            } else {
                HabitBars(habits: marks(findings), selected: selected) { selected = $0 }
            }
            PeriodComparison(pairs: pairs(data))
        }
    }

    private func pairs(_ data: ReviewReport) -> [PeriodPair] {
        let now = data.summary, before = data.trend?.previous
        let percent: (Double) -> String = { Words.number(($0 * 10).rounded() / 10) + "%" }
        return [PeriodPair(name: "Calls", now: now?.calls, before: before?.calls, write: Words.number),
                PeriodPair(name: "Avoidable calls", now: now?.avoidable_percent, before: before?.avoidable_percent, write: percent),
                PeriodPair(name: "Failed calls", now: now?.error_percent, before: before?.error_percent, write: percent),
                PeriodPair(name: "Tokens read", now: now?.answer_tokens, before: before?.answer_tokens, write: Words.number)]
    }
    /// The same figures as one line above the list.
    private func periods(_ data: ReviewReport) -> String {
        pairs(data).map { pair in
            let now = pair.now.map(pair.write) ?? "—"
            let before = pair.before.flatMap { $0 > 0 ? " (\(pair.write($0)) before)" : nil } ?? ""
            return "\(pair.name): \(now)\(before)"
        }.joined(separator: " · ")
    }
    private func sentence(_ findings: [ReviewReport.Finding]) -> String {
        let habits = marks(findings)
        guard let worst = HabitBars.ranked(habits).first else { return "Nothing to improve in this period." }
        return HabitBars.byTime(habits) ? "Most time lost: \(named(worst.title)) (\(Words.duration(worst.lost)))" : "Most avoidable calls: \(named(worst.title)) (\(Words.number(worst.avoidable)))"
    }
    private func marks(_ findings: [ReviewReport.Finding]) -> [HabitMark] {
        findings.map { HabitMark(id: $0.id, title: plain($0.title), times: $0.times, avoidable: $0.avoidable, lost: $0.lost) }
    }
    private func note(_ data: ReviewReport) -> String {
        guard let verdict = data.trend?.verdict else { return "" }
        return ["better", "worse", "unchanged"].contains(verdict) ? Words.plain(verdict) + " than the period before" : Words.plain(verdict)
    }

    private var clientPicker: some View {
        Picker("Agent client", selection: $client) {
            Text("All clients").tag("")
            ForEach(clients, id: \.self) { Text($0).tag($0) }
        }.labelsHidden().frame(maxWidth: 180).accessibilityLabel("Agent client")
    }

    private func list(_ data: ReviewReport, _ findings: [ReviewReport.Finding], _ finding: ReviewReport.Finding?) -> some View {
        Panel("What to change", note: note(data), padded: false) {
            Table(findings, selection: Binding(get: { finding?.id }, set: { selected = $0 }), sortOrder: $order) {
                TableColumn("Habit", value: \.title) { item in Text(plain(item.title)).lineLimit(1).help(plain(item.title)) }.width(min: 120, ideal: 150)
                TableColumn("Times", value: \.times) { number(Words.number($0.times)) }.width(min: 36, ideal: 44, max: 80)
                TableColumn("Avoidable", value: \.avoidable) { number(Words.number($0.avoidable)) }.width(min: 56, ideal: 62, max: 90)
                TableColumn("Time lost", value: \.lost) { number(Words.duration($0.lost)) }.width(min: 58, ideal: 66, max: 110)
            }
            .alternatingRowBackgrounds(.disabled)
            .frame(height: homeTableHeight(findings.count))
            .overlay { if findings.isEmpty { Text("Nothing to improve in this period.").font(.callout).foregroundStyle(.secondary) } }
            .accessibilityLabel("Review findings")
        } accessory: { clientPicker }
    }
    private func number(_ text: String) -> some View { Text(text).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }

    private func detail(_ finding: ReviewReport.Finding?) -> some View {
        Panel(finding.map { plain($0.title) } ?? "Details") {
            if let finding {
                VStack(alignment: .leading, spacing: 10) {
                    Text(finding.fix ?? "").font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    CallFacts([("Tools", (finding.tools ?? []).map(Words.tool).joined(separator: ", ")), ("Clients", (finding.clients ?? []).joined(separator: ", ")),
                               ("Last seen", finding.last_at.map(Words.time)), ("Tokens read (est.)", (finding.wasted_tokens ?? 0) > 0 ? finding.wasted_tokens.map(Words.number) : nil)])
                    let examples = (finding.examples ?? []).filter { $0.trace_id != nil }
                    ForEach(examples.indices, id: \.self) { index in
                        let example = examples[index]
                        Button([Words.tool(example.tool ?? ""), example.at.map(Words.time)].compactMap { $0 }.joined(separator: ", ")) {
                            router.open(.activity, "calls", example.trace_id ?? "")
                        }.buttonStyle(.link).font(.callout)
                    }
                }.lineLimit(nil)
            } else { Text("Select a habit.").font(.callout).foregroundStyle(.secondary) }
        } accessory: {
            if showing == .picture { HomeClose { selected = nil } }
        }
        .lineLimit(2) // the title only: the text below wraps as far as it needs
    }
    /// Findings start with the technical tool name when a tool failed.
    private func plain(_ title: String) -> String {
        guard let found = title.range(of: "^[a-z]+(?:_[a-z]+)+", options: .regularExpression) else { return title }
        return title.replacingCharacters(in: found, with: Words.tool(String(title[found])))
    }
}
