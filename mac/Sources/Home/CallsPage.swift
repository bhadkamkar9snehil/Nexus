import SwiftUI

/// Every recorded call: search and filters over a picture of them or a table that sorts, and the details of the chosen call.
struct CallsPage: View {
    @Bindable var model: CallsModel
    let showing: Showing, during: String
    let runs: [Run], now: Milliseconds, loading: Bool, failure: String?
    @Environment(Router.self) private var router

    var body: some View {
        // The period of the calls in view, then the part of it chosen on the timeline.
        let start = runs.map(\.started).min() ?? now - 60_000
        let end = runs.reduce(start + 1) { max($0, $1.started + ($1.duration(at: now) ?? 0)) }
        let span = end - start
        let window = (start + span * model.filter.range.lowerBound / 100)...(start + span * model.filter.range.upperBound / 100)
        let rows = model.rows(runs, at: now, window: window)
        let chosen = model.selected.flatMap { id in runs.first { $0.id == id } }
        VStack(spacing: 0) {
            filterBar
            if model.advanced { CallAdvancedFilters(filter: $model.filter, runs: runs, now: now, start: start, end: end, window: window, timeline: showing == .list) }
            Divider()
            GeometryReader { room in
                if let chosen {
                    let detail = CallDetail(run: chosen, runs: runs, now: now) { model.selected = nil } select: { model.selected = $0 }.id(chosen.id)
                    if room.size.width < 700 {
                        VStack(spacing: 0) { detail.frame(height: room.size.height * 0.5); Divider(); records(rows, start, end, window) }
                    } else {
                        HStack(spacing: 0) { records(rows, start, end, window); Divider(); detail.frame(width: 320) }
                    }
                } else { records(rows, start, end, window) }
            }
            if showing == .list { Divider(); summary(rows) }
        }
    }

    @ViewBuilder private func records(_ rows: [CallRow], _ start: Milliseconds, _ end: Milliseconds, _ window: ClosedRange<Milliseconds>) -> some View {
        if showing == .list { table(rows) }
        else if loading { HomePlaceholder("Loading recorded calls…") }
        else if rows.isEmpty { nothing }
        else { picture(rows, start, end, window) }
    }

    private func picture(_ rows: [CallRow], _ start: Milliseconds, _ end: Milliseconds, _ window: ClosedRange<Milliseconds>) -> some View {
        let unknown = rows.filter { !$0.known }.count
        let note = [facts(rows), unknown > 0 ? "\(unknown) without a recorded duration \(unknown == 1 ? "is" : "are") only in the list" : nil].compactMap { $0 }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 12) {
            PictureTitle(callsFinding(rows, during: model.filter.range == 0...100 ? during : " in the chosen span"), note: note)
            TimeStrip(range: $model.filter.range, runs: runs.filter { model.filter.matches($0, at: now) }, start: start, end: end)
            CallsChart(rows: rows, from: window.lowerBound, to: window.upperBound, selected: model.selected) { model.selected = $0 }
        }
        .padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// No call at all teaches what comes here; no match offers the way back.
    private var nothing: some View {
        VStack(spacing: 8) {
            if let failure { Empty(failure + " Nexus keeps trying.", symbol: "exclamationmark.triangle") }
            else if runs.isEmpty {
                Empty("No calls yet. Each tool an agent uses appears here as a point: when it ran and how long it took.", symbol: "chart.dots.scatter")
                Button("See how to connect an agent") { router.open(.settings, "guide") }
            } else {
                Empty("No matching calls. Change the filters or time range.", symbol: "magnifyingglass")
                Button("Clear filters") { model.clear() }
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var filterBar: some View {
        HStack(spacing: 8) {
            TextField("Search calls", text: $model.filter.query).textFieldStyle(.roundedBorder).frame(minWidth: 110, maxWidth: 260).accessibilityLabel("Search calls")
            Picker("Kind", selection: $model.filter.kind) {
                Text("All kinds").tag("All")
                ForEach(callKinds, id: \.self) { Text($0).tag($0) }
            }
            Picker("Status", selection: $model.filter.status) {
                Text("Any status").tag("")
                Text("Needs attention").tag("attention")
                ForEach(callStatuses, id: \.self) { Text(Words.plain($0)).tag($0) }
            }
            Button(model.filter.hidden > 0 ? "Filters (\(model.filter.hidden))" : "Filters") { model.advanced.toggle() }
                .accessibilityValue(model.advanced ? "Open" : "Closed")
            if model.filter.active { Button("Clear") { model.clear() }.buttonStyle(.borderless) }
            Spacer(minLength: 0)
        }
        .labelsHidden().fixedSize(horizontal: false, vertical: true).padding(.horizontal, 12).padding(.vertical, 8)
    }

    private func table(_ rows: [CallRow]) -> some View {
        Table(rows, selection: $model.selected, sortOrder: $model.order) {
            TableColumn("Tool", value: \.tool) { row in Text(row.tool).lineLimit(1).help(row.run.tool) }.width(min: 90, ideal: 200)
            TableColumn("Client", value: \.client) { row in Text(row.client).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary).help(row.client) }.width(min: 60, ideal: 150)
            TableColumn("Status", value: \.status) { StateLabel($0.status) }.width(min: 84, ideal: 100, max: 120)
            TableColumn("Started", value: \.started) { row in Text(HomeFormat.clock(row.started)).monospacedDigit().help(HomeFormat.stamp(row.started)) }.width(min: 86, ideal: 92, max: 110)
            TableColumn("Duration", value: \.duration) { row in
                Text(row.known ? Words.duration(row.duration) + (row.run.ms == nil ? " so far" : "") : "—")
                    .monospacedDigit().lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing)
            }.width(min: 60, ideal: 90, max: 130)
        }
        .overlay {
            if rows.isEmpty {
                Empty(loading ? "Loading recorded calls…" : failure ?? "No matching calls. Change the filters or time range.", symbol: loading ? nil : "magnifyingglass")
            }
        }
        .alternatingRowBackgrounds(rows.count < 20 ? .disabled : .automatic)
        .copiesRow(model.selected) { id in
            guard let row = rows.first(where: { $0.id == id }) else { return id }
            return [row.tool, row.client, row.status, HomeFormat.stamp(row.started), row.known ? Words.duration(row.duration) : "", id].joined(separator: "\t")
        }
        .accessibilityLabel("Call waterfall table")
    }

    /// How many succeeded and how long one usually takes.
    private func facts(_ rows: [CallRow]) -> String {
        let finished = rows.filter { ["passed", "error", "blocked"].contains($0.status) }
        let times = rows.compactMap(\.run.ms).sorted()
        let middle = times.isEmpty ? nil : (times[(times.count - 1) / 2] + times[times.count / 2]) / 2
        var facts = [Words.many(rows.count, "call")]
        if !finished.isEmpty { facts.append("\(Int((Double(finished.filter { $0.status == "passed" }.count) / Double(finished.count) * 100).rounded()))% succeeded") }
        if let middle { facts.append("usually " + Words.duration(middle)) }
        return facts.joined(separator: " · ")
    }
    private func summary(_ rows: [CallRow]) -> some View {
        Text(loading ? "Loading…" : facts(rows))
            .font(.callout).foregroundStyle(.secondary).monospacedDigit()
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 6)
    }
}
