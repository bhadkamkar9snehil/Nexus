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
    var fleetJobId: String?, agentId: String?, workflowId: String?, workflowStepId: String?, taskId: String?, messageId: String?
    var traceId: String?, spanId: String?, parentSpanId: String?, device: String?, peer: String?, messageKind: String?, hop: Int?, outcome: String?
    var queueMs: Double?, preparationMs: Double?, executionMs: Double?, httpStatus: Int?, responder: String?, errorType: String?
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

struct Responder: Codable, Hashable, Sendable { var enabled: Bool?, autonomy: String?, agentId: String? }
struct Peer: Codable, Identifiable, Hashable, Sendable {
    struct Allow: Codable, Hashable, Sendable { var chat: Bool?, mail: Bool?, fleet: Bool?, tools: Bool? }
    var name: String, enabled: Bool, paired: Bool, own: Bool?, online: Bool?, route: String?, url: String?, os: String?, allow: Allow?, responder: Responder?
    var id: String { name }
    var status: String { !enabled ? "Disabled" : !paired ? "Pairing" : online == nil ? "Paired" : online! ? "Online" : "Offline" }
    var routeName: String? { ["lan": "local network", "tailscale": "Tailscale", "relay": "the internet relay"][route ?? ""] }
}
struct PeerInfo: Codable, Sendable {
    struct Own: Codable, Sendable { var name: String, addresses: [String]?, tailscale: Bool? }
    let own: Own?, peers: [Peer], responder: Responder?, checking: Bool?
    private enum CodingKeys: String, CodingKey { case own = "self", peers, responder, checking }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        own = try values.decodeIfPresent(Own.self, forKey: .own)
        peers = try values.decodeIfPresent([Peer].self, forKey: .peers) ?? []
        responder = try values.decodeIfPresent(Responder.self, forKey: .responder)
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
        "jev_browse": "Browser tasks", "jev_desktop": "App tasks", "find_files": "Find files & folders", "map_files": "Organize a file map", "jev_search_content": "Search inside files with Jev",
        "search_local": "Local content search", "network_probe": "Network investigation", "search_status": "Search readiness", "jev_select_workflow": "Select a workflow", "jev_rank_results": "Rank search results",
        "jev_classify_failure": "Classify a failure", "jev_verify_result": "Verify an outcome", "start_process": "Start a process", "read_process_output": "Read process output", "interact_with_process": "Send process input",
        "list_sessions": "List terminal sessions", "force_terminate": "Terminate a session", "list_processes": "List processes", "kill_process": "Terminate a process", "nexus_read_file": "Read a text file",
        "nexus_read_document": "Read Word, Excel or PDF", "nexus_write_file": "Write a text file", "nexus_edit_file": "Edit a text file", "nexus_peers": "Peer connections", "nexus_mail": "Agent mail and chat",
        "nexus_webhooks": "GitLab webhooks", "nexus_events": "Nexus events", "jev_ask": "Ask Jev", "visual_ocr": "Read text in an image", "visual_find": "Find something in an image", "web_scrape": "Read a web page",
        "browser_read_page": "Read an open web page", "safari": "Use Safari", "safari_read": "Look at Safari", "nexus_upload_file": "Upload client file", "nexus_transfer_file": "Transfer binary file", "restart_application": "Restart an application",
        "restart_status": "Check restart status", "nexus_start_task": "Start managed task", "nexus_run_script": "Run a script", "nexus_runs": "Script and command runs"]
    private static let groups: [(String, Set<String>)] = [
        ("Agents", ["nexus_peers", "nexus_mail", "nexus_webhooks", "nexus_events", "nexus_workflow", "nexus_fleet", "list_devices", "peer_send", "peer_receive", "peer_responder"]),
        ("Terminal", ["nexus_run_script", "nexus_runs", "nexus_start_task", "start_process", "read_process_output", "interact_with_process", "list_sessions", "force_terminate", "list_processes", "kill_process", "restart_application", "restart_status"]),
        ("Browser", ["jev_browse", "browser_read_page", "web_scrape", "safari", "safari_read"]), ("Desktop", ["jev_desktop"]), ("Network", ["network_probe"]),
        ("Search", ["find_files", "map_files", "jev_search_content", "search_local", "search_status", "start_search", "get_more_search_results", "stop_search", "list_searches", "list_directory", "get_file_info", "read_multiple_files",
                    "create_directory", "copy_file", "move_file", "nexus_read_file", "nexus_read_image", "nexus_read_document", "nexus_write_file", "nexus_append_file", "nexus_edit_file", "nexus_transfer_file", "nexus_upload_file"])]

    /// "waiting_review" to "Waiting review".
    static func plain(_ state: String) -> String { let text = state.replacingOccurrences(of: "_", with: " "); return text.prefix(1).uppercased() + text.dropFirst() }
    static func tool(_ name: String) -> String { tools[name] ?? plain(name.hasPrefix("nexus_") ? String(name.dropFirst(6)) : name) }
    static func group(_ tool: String) -> String { groups.first { $0.1.contains(tool) }?.0 ?? (tool.hasPrefix("visual_") ? "Visual" : tool.hasPrefix("jev_") ? "Decisions" : "Nexus") }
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
