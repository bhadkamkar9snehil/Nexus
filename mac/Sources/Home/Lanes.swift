import SwiftUI

private let minute = 60_000.0, hour = 60 * minute, day = 24 * hour
private let knownClients = ["claude-code": "Claude Code", "codex-mcp-client": "Codex", "claude-ai": "Claude Desktop", "shared-harness-cli": "Command line"]
private let kindNames = ["Search": "files", "Terminal": "commands", "Browser": "browser", "Desktop": "apps", "Visual": "images", "Network": "network", "Agents": "messages", "Decisions": "Jev", "Nexus": "other"]

private func clientName(_ client: String) -> String {
    if let known = knownClients[client] { return known }
    let name = client.replacingOccurrences(of: "-", with: " ").trimmingCharacters(in: .whitespaces)
    return Words.plain(name.isEmpty ? "Unknown client" : name)
}

/// Everyone who used Nexus here: an agent's program, or another computer.
struct AgentLane: Identifiable {
    var name: String, client = "", remote = false, runs: [Run] = [], last: Milliseconds = 0, running: Run? = nil
    var id: String { name }
    var failed: Int { runs.filter(\.failed).count }
    /// A pause of up to two minutes between calls is still work: the agent is thinking.
    func active(_ now: Milliseconds) -> Bool { running != nil || last > 0 && now - last < 2 * minute }

    /// Most recent first; registered agents that made no call come after them.
    static func all(_ runs: [Run], registered: [String] = []) -> [AgentLane] {
        var found: [String: AgentLane] = [:]
        for run in runs where run.source != "peer" { // deliveries between computers; the messages themselves are listed
            let computer = run.client.flatMap { $0.hasPrefix("nexus-remote:") && $0.count > 13 ? String($0.dropFirst(13)) : nil }
            let name = computer ?? clientName(run.client ?? "")
            var lane = found[name] ?? AgentLane(name: name, client: run.client ?? "", remote: computer != nil)
            lane.runs.append(run)
            lane.last = max(lane.last, run.started)
            if run.shownStatus == "running" { lane.running = run }
            found[name] = lane
        }
        let idle = registered.filter { found[$0] == nil }.map { AgentLane(name: $0) }
        return found.values.sorted { ($1.last, $0.name) < ($0.last, $1.name) } + idle
    }
    /// What the calls were about, the most frequent first: "Files, commands and images".
    var about: String {
        var counts: [String: Int] = [:]
        for run in runs { counts[kindNames[Words.group(run.tool)] ?? "other", default: 0] += 1 }
        let top = counts.sorted { ($1.value, $0.key) < ($0.value, $1.key) }.prefix(3).map(\.key)
        let text = top.count > 1 ? top.dropLast().joined(separator: ", ") + " and " + top.last! : top.first ?? ""
        return text.prefix(1).uppercased() + text.dropFirst()
    }
}

/// The last 24 hours; less when the kept calls do not reach back that far, so that a missing record never looks like rest.
func timelineStart(_ runs: [Run], now: Milliseconds) -> Milliseconds {
    let oldest = runs.reduce(now) { min($0, $1.started) }
    return runs.count >= 500 && oldest > now - day ? min(oldest, now - hour) : now - day
}

struct HourTick: Identifiable {
    let at: Milliseconds, x: Double, label: String
    var id: Double { at }
    static func all(from: Milliseconds, to now: Milliseconds) -> [HourTick] {
        let span = (now - from) / hour, step: Double = span > 14 ? 4 : span > 7 ? 2 : span > 3 ? 1 : 0.5
        let calendar = Calendar.current
        var parts = calendar.dateComponents([.year, .month, .day, .hour], from: Words.date(from))
        if step >= 1 { parts.hour = (parts.hour ?? 0) / Int(step) * Int(step) }
        guard let first = calendar.date(from: parts) else { return [] }
        var ticks: [HourTick] = [], at = first.timeIntervalSince1970 * 1000
        while at < now {
            let x = (at - from) / (now - from)
            if x >= 0, x < 1 {
                let format: Date.FormatStyle = step < 1 ? .dateTime.hour().minute() : .dateTime.hour()
                ticks.append(HourTick(at: at, x: x, label: x > 0.88 ? "" : Words.date(at).formatted(format)))
            }
            at += step * hour
        }
        return ticks
    }
}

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
