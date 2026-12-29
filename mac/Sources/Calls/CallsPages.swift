import SwiftUI

private let periods = [("all", "All time"), ("1", "Last hour"), ("24", "Last 24 hours"), ("168", "Last 7 days")]

/// The recorded calls, the commands agents started, the review of agent habits and what calls cost.
/// The period, the pause and the call filters stay while the views change.
struct CallsPages: View {
    let tab: String, arg: String
    private let runs = Feeds.runs
    @Local private var period = "all"
    @Local private var paused: (runs: [Run], at: Milliseconds)?
    @Local private var now = HomeFormat.nowMs()
    @Local private var calls = CallsModel()
    @AppStorage("showing.calls") private var showingCalls = Showing.picture
    @AppStorage("showing.review") private var showingReview = Showing.picture
    @AppStorage("showing.usage") private var showingUsage = Showing.picture

    var body: some View {
        content
            .following(runs)
            .toolbar { toolbar }
            .onChange(of: tab + "/" + arg, initial: true) { _, _ in
                if tab == "calls", !arg.isEmpty { calls.open(arg) }
            }
            // Running calls and a limited period move with the clock.
            .task(id: ticking) {
                now = HomeFormat.nowMs()
                while ticking, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(1))
                    if Changes.shared.visible { now = HomeFormat.nowMs() }
                }
            }
    }

    private var ticking: Bool {
        paused == nil && (tab == "calls" || tab == "usage") && (period != "all" || (runs.value ?? []).contains { $0.shownStatus == "running" })
    }
    private var at: Milliseconds { paused?.at ?? now }
    private var scoped: [Run] {
        let source = paused?.runs ?? runs.value ?? []
        guard let hours = Double(period) else { return source }
        let cutoff = at - hours * 3_600_000
        return source.filter { $0.started >= cutoff }
    }
    private var loading: Bool { runs.value == nil && runs.error == nil }
    private var failure: String? { runs.value == nil ? runs.error : nil }

    /// The chosen period inside a sentence.
    private var during: String { ["1": " in the last hour", "24": " in the last 24 hours", "168": " in the last 7 days"][period] ?? "" }

    @ViewBuilder private var content: some View {
        switch tab {
        case "sessions": SessionsPage(runs: scoped, loading: loading, failure: failure)
        case "commands": CommandsPage()
        case "review": ReviewPage(hours: period == "all" ? "168" : period, showing: showingReview)
        case "usage": UsagePage(showing: showingUsage, runs: scoped.filter { $0.source != "peer" }, loading: loading, failure: failure)
        default: CallsPage(model: calls, showing: showingCalls, during: during, runs: scoped, now: at, loading: loading, failure: failure)
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if tab != "commands" {
                if tab != "sessions" { ShowingPicker(showing: tab == "calls" ? $showingCalls : tab == "review" ? $showingReview : $showingUsage) }
                Picker("Period", selection: $period) { ForEach(periods, id: \.0) { Text($0.1).tag($0.0) } }.help("Period")
                if tab == "calls" {
                    Toggle(isOn: Binding(get: { paused != nil }, set: { on in
                        paused = on ? (runs.value ?? [], HomeFormat.nowMs()) : nil
                        now = HomeFormat.nowMs()
                    })) { Label(paused == nil ? "Pause live calls" : "Resume live calls", systemImage: paused == nil ? "pause.fill" : "play.fill") }
                        .help(paused == nil ? "Pause live calls" : "Resume live calls")
                }
            }
        }
    }
}
