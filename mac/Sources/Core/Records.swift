// The records the service sends, and how every page words them. Same names and rules as monitor-ui/data.ts and mail.tsx.
import SwiftUI

typealias Milliseconds = Double // since 1970, as the service writes a moment

struct FieldShape: Codable, Hashable, Sendable { var name: String, type: String, bytes: Int?, count: Int? }
struct UsageSample: Codable, Hashable, Sendable { var atMs: Double, inputTokens: Double, outputTokens: Double }
struct VisualTelemetry: Codable, Hashable, Sendable {
    var model: String?, cacheHit: Bool?, verdict: String?, assetHashes: [String]?, contractHash: String?, deduplicated: Bool?, observations: Int?
}
/// One recorded call.
struct Run: Codable, Identifiable, Hashable, Sendable {
    var id: String, tool: String, status: String, started: Milliseconds
    var ms: Double?, client: String?, clientVersion: String?, source: String?, backend: String?, session: String?
    var agentId: String?, taskId: String?, messageId: String?, conn: String?, folder: String?, target: String?
    var traceId: String?, spanId: String?, parentSpanId: String?, device: String?, peer: String?, messageKind: String?, hop: Int?, outcome: String?
    var queueMs: Double?, preparationMs: Double?, executionMs: Double?, httpStatus: Int?, errorType: String?
    var requestFields: [FieldShape]?, responseFields: [FieldShape]?, requestBytes: Double?, responseBytes: Double?, transferBytes: Double?, transferDirection: String?
    var usageSamples: [UsageSample]?, visual: VisualTelemetry?, decisions: Int?, steps: Int?
    var inputTokens: Double?, outputTokens: Double?, estimatedJevUsd: Double?, usagePartial: Bool?
    var failed: Bool { status == "error" || status == "blocked" }
    /// A call that never reported its end is not running for ever.
    var shownStatus: String { status == "running" && Date.now.timeIntervalSince1970 * 1000 - started > 150_000 ? "unconfirmed" : status }
}
struct Metric: Codable, Hashable, Sendable { var label: String, value: JSON?, unit: String? }
struct Check: Codable, Identifiable, Hashable, Sendable { var id: String, name: String, state: String, summary: String, detail: String?, metrics: [Metric]?
    var unhealthy: Bool { state == "attention" || state == "error" }
}
struct RuntimeReport: Codable, Sendable {
    struct Client: Codable, Hashable, Sendable { var name: String, registered: Bool }
    var checkedAt: Milliseconds, checks: [Check], agents: [Client]?, scope: String?
}
struct VersionInfo: Codable, Sendable { var version: String?, source: String?, latest: String?, url: String?, newer: Bool? }

struct Peer: Codable, Identifiable, Hashable, Sendable {
    struct Allow: Codable, Hashable, Sendable { var chat: Bool?, mail: Bool?, tools: Bool? }
    var name: String, enabled: Bool, paired: Bool, own: Bool?, online: Bool?, route: String?, url: String?, os: String?, allow: Allow?
    var local: Bool? = nil
    var label: String { local == true ? "This computer" : name }
    var id: String { name }
    var status: String { !enabled ? "Disabled" : !paired ? "Pairing" : online == nil ? "Paired" : online! ? "Online" : "Offline" }
    var routeName: String? { ["lan": "local network", "tailscale": "Tailscale", "relay": "the internet relay"][route ?? ""] }
}
struct PeerInfo: Codable, Sendable {
    struct Own: Codable, Sendable { var name: String, addresses: [String]?, tailscale: Bool? }
    let own: Own?, peers: [Peer], checking: Bool?
    private enum CodingKeys: String, CodingKey { case own = "self", peers, checking }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        own = try values.decodeIfPresent(Own.self, forKey: .own)
        peers = try values.decodeIfPresent([Peer].self, forKey: .peers) ?? []
        checking = try values.decodeIfPresent(Bool.self, forKey: .checking)
    }
}
struct ThreadSummary: Codable, Identifiable, Hashable, Sendable {
    struct Latest: Codable, Hashable, Sendable { var at: Milliseconds, box: String, preview: String }
    var peer: String, unread: Int, latest: Latest?
    var id: String { peer }
}
struct ThreadSummaries: Codable, Sendable { var threads: [ThreadSummary] }

enum Feeds { // reads that several pages share
    @MainActor static var peers: Feed<PeerInfo> { .at("/api/peers") }
    @MainActor static var mail: Feed<ThreadSummaries> { .at("/api/mail?summary=1") }
    @MainActor static var runs: Feed<[Run]> { .at("/runs") }
    @MainActor static var runtime: Feed<RuntimeReport> { .at("/runtime", every: .seconds(30)) }
    @MainActor static var version: Feed<VersionInfo> { .at("/version", every: .seconds(600)) }
}

/// How numbers, moments, tools and states read, the same on every page.
enum Words {
    private static let tools: [String: String] = [
        "browse_website": "Browser tasks", "playwright": "Use a browser", "operate_app": "App tasks", "find_files": "Find files & folders", "map_files": "Organize a file map", "search_files_by_meaning": "Search inside files with Jev",
        "search_file_contents": "Local content search", "network_probe": "Network investigation", "file_index_status": "Search readiness", "suggest_workflow": "Select a workflow", "rank_results": "Rank search results",
        "diagnose_failure": "Classify a failure", "judge_result": "Verify an outcome", "start_process": "Start a process", "read_process_output": "Read process output", "interact_with_process": "Send process input",
        "list_sessions": "List terminal sessions", "force_terminate": "Terminate a session", "list_processes": "List processes", "kill_process": "Terminate a process", "read_file": "Read a text file",
        "read_document": "Read Word, Excel or PDF", "write_file": "Write a text file", "edit_file": "Edit a text file", "pair_computers": "Computers and agents", "message_agents": "Messages between agents", "tailscale_network": "Tailscale",
        "gitlab_webhooks": "GitLab webhooks", "poll_events": "Nexus events", "judge_questions": "Ask Jev", "read_text_in_image": "Read text in an image", "visual_find": "Find something in an image", "read_web_page": "Read a web page",
        "read_browser_tab": "Read an open web page", "safari": "Use Safari", "safari_read": "Look at Safari", "upload_file": "Upload client file", "transfer_file": "Transfer binary file", "restart_application": "Restart an application",
        "restart_status": "Check restart status", "run_long_task": "Start managed task", "run_script": "Run a script", "list_runs": "Script and command runs"]
    private static let groups: [(String, Set<String>)] = [
        ("Agents", ["pair_computers", "message_agents", "gitlab_webhooks", "poll_events", "list_devices", "peer_send", "peer_receive"]),
        ("Terminal", ["run_script", "list_runs", "run_long_task", "start_process", "read_process_output", "interact_with_process", "list_sessions", "force_terminate", "list_processes", "kill_process", "restart_application", "restart_status"]),
        ("Browser", ["playwright", "browse_website", "read_browser_tab", "read_web_page", "safari", "safari_read"]), ("Desktop", ["operate_app"]), ("Network", ["network_probe", "tailscale_network"]),
        ("Search", ["find_files", "map_files", "search_files_by_meaning", "search_file_contents", "file_index_status", "start_search", "get_more_search_results", "stop_search", "list_searches", "list_directory", "get_file_info", "read_multiple_files",
                    "create_directory", "copy_file", "move_file", "read_file", "read_image", "read_document", "write_file", "append_file", "edit_file", "transfer_file", "upload_file"])]

    /// "waiting_review" to "Waiting review".
    static func plain(_ state: String) -> String { let text = state.replacingOccurrences(of: "_", with: " "); return text.prefix(1).uppercased() + text.dropFirst() }
    static func tool(_ name: String) -> String { tools[name] ?? plain(name) }
    static func group(_ tool: String) -> String { groups.first { $0.1.contains(tool) }?.0 ?? (tool.hasPrefix("visual_") ? "Visual" : (tool.hasPrefix("judge_") || ["rank_results", "diagnose_failure", "suggest_workflow"].contains(tool)) ? "Decisions" : "Nexus") }
    static func many(_ count: Int, _ one: String) -> String { "\(number(Double(count))) \(one)\(count == 1 ? "" : "s")" }
    private static let english = Locale(identifier: "en_US") // the app speaks English; a compact number of another region would not
    static func number(_ value: Double) -> String {
        value >= 100_000 ? value.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(english)) : value.formatted(.number.precision(.fractionLength(0...1)).locale(english))
    }
    static func money(_ dollars: Double) -> String { String(format: dollars < 0.01 ? "$%.6f" : "$%.4f", dollars) }
    static func duration(_ ms: Double) -> String {
        if ms < 1000 { return "\(Int(ms.rounded())) ms" }
        if ms < 59_995 { return String(format: "%.2f s", ms / 1000) }
        let s = Int((ms / 1000).rounded())
        if s < 3600 { return "\(s / 60) min" + (s % 60 > 0 ? " \(s % 60) s" : "") }
        let m = Int((Double(s) / 60).rounded())
        return "\(m / 60) h" + (m % 60 > 0 ? " \(m % 60) min" : "")
    }
    static func size(_ bytes: Double) -> String { bytes < 1_048_576 ? "\(max(1, Int((bytes / 1024).rounded()))) KB" : String(format: "%.1f MB", bytes / 1_048_576) }
    static func date(_ at: Milliseconds) -> Date { Date(timeIntervalSince1970: at / 1000) }
    static func date(iso text: String) -> Date? { (try? Date(text, strategy: .iso8601)) ?? (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) }
    /// A moment, written the same on every page: "28 Dec, 14:05".
    static func time(_ date: Date) -> String { date.formatted(.dateTime.day().month(.abbreviated).hour().minute()) }
    static func time(_ at: Milliseconds) -> String { time(date(at)) }
    /// "Just now", "5 min ago", "14:05", "Yesterday, 14:05" or "28 Dec, 14:05".
    static func moment(_ at: Milliseconds, now: Date = .now) -> String {
        let date = date(at), passed = now.timeIntervalSince(date), clock = date.formatted(.dateTime.hour().minute())
        if passed < 60 { return "Just now" }
        if passed < 3600 { return "\(Int(passed / 60)) min ago" }
        if Calendar.current.isDate(date, inSameDayAs: now) { return clock }
        if Calendar.current.isDate(date, inSameDayAs: now.addingTimeInterval(-86_400)) { return "Yesterday, " + clock }
        return time(date)
    }

    enum Tone { case good, active, warning, danger, plain
        /// The dot. Only a warning or a fault also colours its words, because somebody has to act.
        var color: Color { switch self { case .good: .green; case .active: .blue; case .warning: .orange; case .danger: .red; case .plain: .secondary } }
        var alarming: Bool { self == .warning || self == .danger }
    }
    private static let tones: [(Tone, Set<String>)] = [
        (.good, ["passed", "healthy", "completed", "accepted", "verified", "online", "processed", "delivered"]), (.active, ["ready", "configured", "running", "working", "active"]),
        (.warning, ["blocked", "attention", "approval", "review", "uncertain", "unconfirmed", "delivery_unknown", "ci_wait"]), (.danger, ["error", "failed", "rejected", "worker_error", "command_failed"])]
    static func tone(_ state: String) -> Tone { tones.first { $0.1.contains(state) }?.0 ?? .plain }
}
