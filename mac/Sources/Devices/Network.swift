// The owner's devices, as Tailscale and Nexus see them together, and the actions on them. Same rules as monitor-ui/network.ts.
import AppKit
import SwiftUI

struct TailDevice: Decodable, Hashable, Sendable {
    var name: String, os: String, address: String?, online: Bool, mine: Bool?, tags: [String]?, path: String?, received: Double?, sent: Double?, networks: [String]?
    var offersExit: Bool?, isExit: Bool?, takesFiles: Bool?, lastSeen: String?, signInExpires: String?, expired: Bool?, nexus: String?, actions: [String]?
    var version: String?, newer: String?, network: String? // only of this device
    private enum CodingKeys: String, CodingKey {
        case name, os, address, online, mine, tags, path, received, sent, networks, expired, nexus, actions, version, newer, network
        case offersExit = "offers_exit", isExit = "is_exit", takesFiles = "takes_files", lastSeen = "last_seen", signInExpires = "sign_in_expires"
    }
    /// Until Tailscale signs this device out; nothing when it never does.
    var daysLeft: Int? {
        if expired == true { return 0 }
        guard let end = signInExpires.flatMap(Words.date(iso:)) else { return nil }
        return Int((end.timeIntervalSinceNow / 86_400).rounded(.up))
    }
    var signIn: String? { daysLeft.map { $0 > 0 ? Words.many($0, "day") : "Expired" } }
}
struct SharedApp: Decodable, Hashable, Sendable, Identifiable {
    var port: Int, path: String?, target: String, reach: String, url: String?
    var id: String { "\(port)\(path ?? "")" }
    var name: String {
        if let path, path != "/" { return String(path.dropFirst()) }
        return target.replacing(/^https?(\+insecure)?:\/\/(127\.0\.0\.1|localhost):?/, with: "Port ")
    }
    var plainTarget: String { target.replacing(/^https?:\/\//, with: "") }
}
struct Tailnet: Decodable, Sendable {
    var own: TailDevice, settings: JSON?, shared: [SharedApp]?, warnings: [String]?, devices: [TailDevice]?
    private enum CodingKeys: String, CodingKey { case own = "this_device", settings, shared, warnings, devices }
}
extension Feeds {
    /// Every read starts Tailscale's own program, so once a minute is enough. An action reads again at once.
    @MainActor static var tailnet: Feed<Tailnet> { .at("/api/tailscale", every: .seconds(60)) }
}

/// One computer on the screens: its Tailscale side, its Nexus side, or both.
struct Node: Identifiable, Hashable {
    var id: String, device: TailDevice?, peer: Peer?, online: Bool, os: String
    var symbol: String {
        if os == "iOS" || os == "android" { return id.lowercased().contains("ipad") ? "ipad" : "iphone" }
        if os == "linux" { return "server.rack" }
        return os == "macOS" || id.localizedCaseInsensitiveContains("laptop") || id.localizedCaseInsensitiveContains("book") ? "laptopcomputer" : "desktopcomputer"
    }
    var system: String { ["windows": "Windows", "linux": "Linux", "android": "Android"][os] ?? os }
    var pathName: String {
        if let path = device?.path { return Self.path(path) }
        return ["lan": "Local network", "tailscale": "Tailscale", "relay": "Nexus relay"][peer?.route ?? ""] ?? "No traffic yet"
    }
    static func path(_ path: String) -> String { ["direct": "Direct", "relayed": "Relayed", "peer relay": "Through a device"][path] ?? Words.plain(path) }
    var state: String { device == nil ? peer?.status ?? "" : online ? "Online" : ago }
    private var ago: String {
        guard let at = device?.lastSeen.flatMap(Words.date(iso:)) else { return "Offline" }
        let minutes = max(0, Int(-at.timeIntervalSinceNow / 60))
        return minutes < 60 ? "\(minutes) min ago" : minutes < 1440 ? "\(minutes / 60) h ago" : Words.many(minutes / 1440, "day") + " ago"
    }
    func `is`(_ name: String?) -> Bool { name != nil && (name == peer?.name || name == id) }

    /// Paired computers and Tailscale devices, each once. Outside exit servers are only a choice on the Network view.
    static func all(_ net: Tailnet?, _ info: PeerInfo?) -> [Node] {
        var left = info?.peers ?? []
        let both = (net?.devices ?? []).filter { !($0.tags ?? []).contains { $0.contains("mullvad") } }.map { device in
            let peer = device.nexus.flatMap { name in left.first { $0.name == name } }
            // A computer can be paired under two names. It is still one device; Access lists every pairing.
            left.removeAll { $0.name == peer?.name || device.address != nil && $0.url?.contains("//\(device.address!):") == true }
            return Node(id: device.name, device: device, peer: peer, online: device.online, os: device.os)
        }
        let rest = left.map { Node(id: $0.name, device: nil, peer: $0, online: $0.online == true, os: $0.os ?? "") }
        func rank(_ node: Node) -> Int { (node.online ? 4 : 0) + (node.peer?.own == true ? 2 : 0) + (node.device?.mine == true ? 1 : 0) }
        return (both + rest).sorted { a, b in
            let (x, y) = (rank(a), rank(b)), (s, t) = (a.device?.lastSeen ?? "", b.device?.lastSeen ?? "")
            return x != y ? x > y : s != t ? s > t : a.id < b.id
        }
    }
    @MainActor static func current() -> [Node] { all(Feeds.tailnet.value, Feeds.peers.value) }
}

/// One action at a time. What opens this computer or ends something is asked first, in the words of the service.
@MainActor @Observable final class DeviceWork {
    private(set) var busy = ""
    private(set) var note = ""
    private(set) var failed = false
    /// `work` returns what to say when it is done.
    func run(_ what: String = "page", _ work: @escaping @MainActor () async throws -> String?) {
        guard busy.isEmpty else { return }
        busy = what; note = ""; failed = false
        Task {
            do { note = try await work() ?? "" } catch { note = error.localizedDescription; failed = true }
            busy = ""
        }
    }
    func say(_ text: String) { note = text }
    /// Changes something, then reads the devices again.
    func change(_ done: String? = nil, _ work: @escaping @MainActor () async throws -> JSON?) {
        run { let answer = try await work(); Self.refresh(); return answer == nil ? nil : done }
    }
    static func refresh() { Task { await Feeds.tailnet.refresh() }; Task { await Feeds.peers.refresh() } }

    /// Nothing when the person said no.
    static func act(_ path: String, _ body: [String: JSON]) async throws -> JSON? {
        let first = try await API.post(path, .object(body))
        guard let question = first["question"].string else { return first }
        guard await agreed(question) else { return nil }
        return try await API.post(path, .object(body.merging(["confirm": true]) { $1 }))
    }
    static func device(_ name: String, _ action: String, _ more: [String: JSON] = [:]) async throws -> JSON? {
        try await act("/api/device", ["action": .string(action), "name": .string(name)].merging(more) { $1 })
    }
    static func tailscale(_ action: String, _ more: [String: JSON] = [:]) async throws -> JSON? {
        try await act("/api/tailscale", ["action": .string(action)].merging(more) { $1 })
    }
    static func set(_ settings: [String: JSON]) async throws -> JSON? { try await tailscale("set", ["settings": .object(settings)]) }
    static func agreed(_ question: String) async -> Bool {
        let alert = NSAlert()
        alert.messageText = question
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        guard let window = NSApp.keyWindow ?? NSApp.mainWindow else { return alert.runModal() == .alertFirstButtonReturn }
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }
    /// Sends files one after another; `node` names the device.
    func send(_ files: [URL], to node: String) {
        guard !files.isEmpty else { return }
        run("file") {
            var last = JSON.null
            for file in files {
                self.say("Sending " + file.lastPathComponent)
                let open = file.startAccessingSecurityScopedResource()
                defer { if open { file.stopAccessingSecurityScopedResource() } }
                last = try await API.upload("/api/device/file?to=\(API.part(node))&file=\(API.part(file.lastPathComponent))", file: file)
            }
            return files.count == 1 ? "\(last["sent"].string ?? files[0].lastPathComponent) sent to \(node)" : "\(files.count) files sent to \(node)"
        }
    }
    static func open(_ url: String?) { if let url = url.flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) } }
}
struct WorkNote: View {
    let work: DeviceWork
    var body: some View {
        if !work.note.isEmpty {
            Text(work.note).font(.callout).foregroundStyle(work.failed ? Color.dangerText : Color.secondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.updatesFrequently)
        }
    }
}

// MARK: Recorded calls, as small bar charts

extension Run {
    /// The computer at the other end of a call.
    var computer: String? {
        if source == "peer" { return peer }
        guard let client, client.hasPrefix("nexus-remote:"), client.count > 13 else { return nil }
        return String(client.dropFirst(13))
    }
    func recent(_ now: Milliseconds) -> Bool { shownStatus == "running" || now - started - (ms ?? 0) < 20_000 }
}
/// The calls of the last hour in 28 parts.
struct CallTrace60 {
    static let bins = 28
    var ok = Array(repeating: 0, count: bins), bad = Array(repeating: 0, count: bins), count = 0, failed = 0
    init(_ runs: [Run], now: Milliseconds) {
        for run in runs {
            let at = Int(((run.started - now) / 3_600_000 * Double(Self.bins)).rounded(.down)) + Self.bins
            guard at >= 0 else { continue }
            count += 1
            if run.failed { failed += 1; bad[min(Self.bins - 1, at)] += 1 } else { ok[min(Self.bins - 1, at)] += 1 }
        }
    }
}
struct TraceBars: View {
    let trace: CallTrace60
    var color = Color.markActive, wrong = Color.markFailed
    var body: some View {
        Canvas { context, size in
            let most = max(4, zip(trace.ok, trace.bad).map(+).max() ?? 0), unit = (size.height - 1) / Double(most), step = size.width / Double(CallTrace60.bins)
            for index in 0..<CallTrace60.bins {
                let good = Double(trace.ok[index]) * unit, bad = Double(trace.bad[index]) * unit, x = (Double(index) + 0.19) * step
                if good > 0 { context.fill(Path(CGRect(x: x, y: size.height - good, width: step * 0.62, height: good)), with: .color(color)) }
                if bad > 0 { context.fill(Path(CGRect(x: x, y: size.height - good - bad, width: step * 0.62, height: bad)), with: .color(wrong)) }
            }
        }.accessibilityHidden(true)
    }
}
