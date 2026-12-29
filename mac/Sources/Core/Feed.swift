// What a page shows of the service, kept up to date only while somebody can see it.
import SwiftUI

/// The service says when its data changed. Pages then read again at once, and otherwise only now and then.
@MainActor @Observable final class Changes {
    static let shared = Changes()
    @ObservationIgnored private var readers: [ObjectIdentifier: (calls: Bool, read: () -> Void)] = [:]
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var onlyCalls = true
    /// False while the window is closed, minimized or covered.
    @ObservationIgnored var visible = true { didSet { if visible, !oldValue { announce() } } }
    /// `calls`: only the recorded calls changed, which happens far more often than anything else.
    func announce(calls: Bool = false) {
        guard visible else { return }
        onlyCalls = onlyCalls && calls
        guard pending == nil else { return }
        pending = Task { // several changes within a moment are one
            try? await Task.sleep(for: .milliseconds(400))
            let chosen = readers.values.filter { !onlyCalls || $0.calls }
            pending = nil
            onlyCalls = true
            for reader in chosen { reader.read() }
        }
    }
    fileprivate func follow(_ reader: AnyObject, calls: Bool, _ read: @escaping () -> Void) { readers[ObjectIdentifier(reader)] = (calls, read) }
    fileprivate func leave(_ reader: AnyObject) { readers[ObjectIdentifier(reader)] = nil }
}

/// The last answer to one read. It stays when a page closes, so the page shows it at once when it opens again.
///
///     private let peers = Feed<PeerInfo>.at("/api/peers")
///     var body: some View { List(peers.value?.peers ?? []) { … }.following(peers) }
@MainActor @Observable final class Feed<Value: Decodable & Sendable> {
    private(set) var value: Value?
    private(set) var error: String?
    /// When the last complete answer came.
    private(set) var updated: Date?
    @ObservationIgnored let path: String
    @ObservationIgnored private let every: Duration
    /// The service tells of a change, so other pages only look now and then. No change in the data folder announces these four.
    private var pause: Duration { ["/tasks", "/sessions", "/webhook-events", "/api/fleet/capacity"].contains(path) ? every : max(every, .seconds(30)) }
    @ObservationIgnored private var followers = 0
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var reading = false
    @ObservationIgnored private var again = false
    @ObservationIgnored private var last: Data?
    @ObservationIgnored private var tag: String?

    private init(_ path: String, every: Duration) { self.path = path; self.every = every }
    /// Every page that asks for the same path shares one feed.
    static func at(_ path: String, every: Duration = .seconds(15)) -> Feed {
        let key = path + " " + String(describing: Value.self)
        if let known = feeds[key] as? Feed { return known }
        let feed = Feed(path, every: every)
        feeds[key] = feed
        return feed
    }
    func refresh() async {
        if reading { again = true; return }
        reading = true
        repeat {
            again = false
            do {
                let answer = try await API.send(path, tag: tag)
                if let data = answer.data, data != last {
                    value = try await Self.decoded(data)
                    last = data
                }
                tag = answer.tag
                updated = .now
                if error != nil { error = nil }
            } catch is CancellationError {} catch { if self.error != error.localizedDescription { self.error = error.localizedDescription } }
        } while again
        reading = false
    }
    @concurrent private static func decoded(_ data: Data) async throws -> Value { try API.decode(data) }

    func start() {
        followers += 1
        guard followers == 1 else { return }
        // Checks and versions cost the service real work and do not follow from a change, so they keep their own pace.
        if every < .seconds(30) { Changes.shared.follow(self, calls: path == "/runs") { [weak self] in Task { await self?.refresh() } } }
        loop = Task { [weak self] in
            while !Task.isCancelled, let self {
                if Changes.shared.visible { await self.refresh() }
                // While the service still asks other computers, the page looks again soon.
                let checking = (self.last.flatMap { try? JSONDecoder().decode(Checking.self, from: $0) })?.checking == true
                try? await Task.sleep(for: self.error != nil ? .seconds(3) : checking ? .milliseconds(700) : self.pause)
            }
        }
    }
    func stop() {
        followers -= 1
        guard followers == 0 else { return }
        loop?.cancel(); loop = nil
        Changes.shared.leave(self)
    }
}
private struct Checking: Decodable { let checking: Bool? }
@MainActor private var feeds: [String: AnyObject] = [:]

extension View {
    /// Keeps the feed up to date while this view is on screen.
    func following<Value>(_ feed: Feed<Value>) -> some View { onAppear { feed.start() }.onDisappear { feed.stop() } }
}

/// One action at a time, with its message: for forms and buttons that change something.
@MainActor @Observable final class Action {
    private(set) var busy = false
    var note = ""
    var failed = false
    func run(_ done: String = "", _ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true; note = ""; failed = false
        Task {
            do { try await work(); if note.isEmpty { note = done } } catch { note = error.localizedDescription; failed = true }
            busy = false
        }
    }
}
