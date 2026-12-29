import SwiftUI

/// Whether every part of Nexus on this computer works, and what each check saw.
struct HealthPage: View {
    private let runtime = Feeds.runtime
    @AppStorage("showing.health") private var showing = Showing.picture
    @Local private var checking = false
    @Local private var selected: String?

    var body: some View {
        content.following(runtime).toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                ShowingPicker(showing: $showing)
                Button(checking ? "Checking…" : "Check now") { Task { checking = true; await runtime.refresh(); checking = false } }.disabled(checking)
            }
        }
    }
    @ViewBuilder private var content: some View {
        let checks = runtime.value?.checks ?? []
        let bad = checks.filter(\.unhealthy)
        // The list opens on the first part that needs attention; in the picture problems are already explained. "" means closed.
        let chosen = checks.first { $0.id == (selected ?? (showing == .list ? bad.first?.id : nil)) }
        let title = runtime.value == nil ? "Checking…" : bad.isEmpty ? "Everything is working" : "\(Words.many(bad.count, "part")) \(bad.count == 1 ? "needs" : "need") attention"
        let checked = runtime.value.map { "Checked at " + Words.date($0.checkedAt).formatted(.dateTime.hour().minute().second()) }
        if runtime.value == nil && runtime.error == nil { HomePlaceholder("Checking…") }
        else {
            ScrollPage {
                if runtime.error != nil { Text("The checks are not answering. Recorded calls still show. Nexus keeps trying.").font(.callout).foregroundStyle(Color.warningText) }
                if showing == .picture {
                    if runtime.value != nil {
                        PictureTitle(checks.isEmpty ? "No checks have reported yet" : bad.count == 1 ? "\(named(bad[0].name)) needs attention" : title, note: checked)
                        HomeSplit(showsDetail: chosen != nil) { map(checks, bad) } detail: { if let chosen { detail(chosen) } }
                    }
                } else {
                    HomeSplit(showsDetail: chosen != nil) { table(checks, chosen, title, checked) } detail: { if let chosen { detail(chosen) } }
                }
            }
        }
    }

    /// Problems first and explained; the parts that work take a line each.
    private func map(_ checks: [Check], _ bad: [Check]) -> some View {
        let fine = checks.filter { !$0.unhealthy }
        return VStack(alignment: .leading, spacing: 16) {
            ForEach(bad) { check in
                Button { selected = check.id } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        mark(check)
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(check.name).font(.headline).lineLimit(2)
                                Spacer(minLength: 8)
                                StateLabel(check.state)
                            }
                            Text(check.summary).font(.callout)
                            if let more = check.detail, !more.isEmpty { Text(more).font(.callout).foregroundStyle(.secondary) }
                        }
                    }
                    .padding(12).contentShape(.rect)
                    .background(Color.orange.opacity(selected == check.id ? 0.18 : 0.08), in: .rect(cornerRadius: 10))
                }
                .buttonStyle(.plain).help(check.name).accessibilityElement(children: .combine)
            }
            if !fine.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(bad.isEmpty ? "Parts" : "Everything else").font(.headline).accessibilityAddTraits(.isHeader)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 2) {
                        ForEach(fine) { check in
                            Button { selected = check.id } label: {
                                HStack(spacing: 8) {
                                    mark(check)
                                    Text(check.name).lineLimit(1).truncationMode(.middle)
                                    Text(Words.plain(check.state)).font(.caption).foregroundStyle(.secondary).fixedSize()
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 8).padding(.vertical, 5).contentShape(.rect)
                                .background(Color.accentColor.opacity(selected == check.id ? 0.14 : 0), in: .rect(cornerRadius: 6))
                            }
                            .buttonStyle(.plain).help(check.name + "\n" + check.summary)
                            .accessibilityElement(children: .ignore).accessibilityLabel("\(check.name), \(Words.plain(check.state))").accessibilityHint(check.summary).accessibilityAddTraits(.isButton)
                        }
                    }
                }
            }
        }
    }
    /// The shape says it as well as the colour.
    private func mark(_ check: Check) -> some View {
        let tone = Words.tone(check.state)
        let symbol = tone == .danger ? "xmark.octagon.fill" : tone == .warning ? "exclamationmark.triangle.fill" : tone == .good || tone == .active ? "checkmark.circle.fill" : "circle"
        return Image(systemName: symbol).foregroundStyle(tone.color).accessibilityHidden(true)
    }

    private func table(_ checks: [Check], _ chosen: Check?, _ title: String, _ checked: String?) -> some View {
        Panel(title, note: checked, padded: false) {
            Table(checks, selection: Binding(get: { chosen?.id }, set: { selected = $0 ?? "" })) {
                TableColumn("Part") { check in Text(check.name).lineLimit(1).help(check.name) }.width(min: 90, ideal: 120)
                TableColumn("State") { StateLabel($0.state) }.width(min: 84, ideal: 90, max: 130)
                TableColumn("Seen") { check in Text(check.summary).lineLimit(1).help(check.summary) }.width(min: 100, ideal: 140)
            }
            .alternatingRowBackgrounds(.disabled)
            .frame(height: homeTableHeight(checks.count))
            .accessibilityLabel("Checks")
        }
    }
    private func detail(_ check: Check) -> some View {
        Panel(check.name) {
            VStack(alignment: .leading, spacing: 10) {
                Text(check.detail.flatMap { $0.isEmpty ? nil : $0 } ?? check.summary).font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                CallFacts((check.metrics ?? []).map { metric in
                    switch metric.value {
                    case .number(let value): (metric.label, Words.number(value) + (metric.unit.map { " " + $0 } ?? ""))
                    case .string(let value): (metric.label, value)
                    case .bool(let value): (metric.label, value ? "Yes" : "No")
                    default: (metric.label, nil)
                    }
                })
            }.lineLimit(nil)
        } accessory: { HomeClose { selected = "" } }
        .lineLimit(2).help(check.name) // a very long name of a part must not fill the column
    }
}
