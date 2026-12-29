// When automations ran in the last day and when the schedules run in the next one.
import SwiftUI

private let day: Double = 86_400_000

/// The times a schedule runs between two moments. Cron lines this page cannot read give none.
private func planned(_ rule: JSON, from: Double, to: Double) -> [Double] {
    guard rule["type"].string == "schedule" else { return [] }
    let cron = CronTime.parse(rule["cron"].string ?? "")
    guard cron.freq != .custom else { return [] }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = rule["timezone"].string.flatMap(TimeZone.init(identifier:)) ?? .current
    var match = DateComponents(); match.minute = cron.m
    if cron.freq != .hourly { match.hour = cron.h }
    var found: [Double] = [], at = Words.date(from)
    while found.count < 48, let next = calendar.nextDate(after: at, matching: match, matchingPolicy: .nextTime), next.timeIntervalSince1970 * 1000 <= to {
        at = next
        let weekday = calendar.component(.weekday, from: next) - 1
        if cron.freq == .weekdays, !(1...5).contains(weekday) { continue }
        if cron.freq == .weekly, weekday != cron.d { continue }
        found.append(next.timeIntervalSince1970 * 1000)
    }
    return found
}

private func outcome(_ run: JSON) -> (Mark, String) {
    let state = run["state"].string ?? "", shown = run["jobState"].string ?? state
    return state == "shadow" ? (.quiet, "Tested") : (Mark(state: shown), Words.plain(shown))
}

struct AutomationStrip: View {
    let rules: [AutomationRule], runs: [JSON], openRule: (UUID) -> Void
    @Environment(Router.self) private var router

    var body: some View {
        let now = Date.now.timeIntervalSince1970 * 1000, from = now - day, to = now + day
        let past = runs.filter { ($0["createdAt"].number ?? 0) >= from }
        var next: [(Double, String)] = []
        var lanes = rules.map { rule -> SpanLane in
            let name = ruleName(rule.json), mode = rule.json["mode"].string ?? "", id = rule.json["id"].string
            let times = mode == "disabled" ? [] : planned(rule.json, from: now, to: to)
            if mode == "active", let first = times.first { next.append((first, name)) }
            let note = mode == "disabled" ? "Off" : rule.json["type"].string != "schedule" ? "On a GitLab issue" : CronTime.parse(rule.json["cron"].string ?? "").freq == .custom ? "Custom times not drawn" : mode == "shadow" ? "Test only" : ""
            return SpanLane(id: rule.uid.uuidString, title: name, note: note, spans: past.filter { $0["rule"].string == id }.map(mark)
                + times.map { Span(id: "next:\(rule.uid.uuidString):\($0)", from: $0, to: $0, mark: mode == "active" ? .running : .quiet, label: "\(name), \(mode == "shadow" ? "test" : "run") planned \(Words.time($0))", planned: true) })
        }
        let known = Set(rules.compactMap { $0.json["id"].string }), removed = past.filter { !known.contains($0["rule"].string ?? "") }
        if !removed.isEmpty { lanes.append(SpanLane(id: "removed", title: "Removed automation", spans: removed.map(mark))) }
        return VStack(alignment: .leading, spacing: 10) {
            PictureTitle(finding(past, next.min { $0.0 < $1.0 }), note: "Last 24 hours and the next 24. Dashed marks are planned.")
            MarkLegend(marks: [.done, .failed, .running, .waiting, .quiet], words: [.done: "Completed", .running: "Running or planned", .quiet: "Test or stopped"])
            SpanChart(lanes: lanes, from: from, to: to, now: now, selected: nil) { open($0, past) }
        }.padding(.vertical, 4)
    }
    private func mark(_ run: JSON) -> Span {
        let time = run["createdAt"].number ?? 0, result = outcome(run)
        return Span(id: "run:\(run["key"].string ?? String(time))", from: time, to: time, mark: result.0, label: "\(result.1) \(Words.time(time))" + (run["reason"].string.map { ", " + $0 } ?? ""))
    }
    /// A past run opens its task; a planned one opens its automation.
    private func open(_ id: String, _ past: [JSON]) {
        if id.hasPrefix("next:") { if let uid = UUID(uuidString: String(id.dropFirst(5).prefix(36))) { openRule(uid) } }
        else if let run = past.first(where: { "run:\($0["key"].string ?? String($0["createdAt"].number ?? 0))" == id }) {
            if let job = run["jobId"].string { router.open(.work, "tasks", job) }
            else if let rule = rules.first(where: { $0.json["id"].string == run["rule"].string }) { openRule(rule.uid) }
        }
    }
    private func finding(_ past: [JSON], _ next: (Double, String)?) -> String {
        let failed = past.filter { outcome($0).0 == .failed }.count
        let ran = past.isEmpty ? "No runs in the last 24 hours" : failed > 0 ? "\(failed) of \(Words.many(past.count, "run")) failed in the last 24 hours" : "\(Words.many(past.count, "run")) in the last 24 hours, none failed"
        return ran + (next.map { "; next is \($0.1.count > 48 ? $0.1.prefix(47) + "…" : $0.1[...]) at \(Words.date($0.0).formatted(date: .omitted, time: .shortened))" } ?? "; nothing is scheduled")
    }
}
