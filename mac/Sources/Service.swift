// Runs the Nexus service, reads what it reports and starts it again after a crash.
import AppKit

/// Hands over what a process prints, line by line.
@MainActor final class LineReader {
    private var pending = Data()
    private let line: (String) -> Void
    init(_ handle: FileHandle, _ line: @escaping (String) -> Void) {
        self.line = line
        handle.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async { MainActor.assumeIsolated { self.read(data) } }
        }
    }
    private func read(_ data: Data) {
        pending.append(data)
        while let end = pending.firstIndex(of: 10) {
            line(String(decoding: pending[pending.startIndex..<end], as: UTF8.self))
            pending.removeSubrange(pending.startIndex...end)
        }
    }
}

enum ServiceState: Equatable { case starting, running, problem(String) }

@MainActor final class Service {
    var changed: () -> Void = {}
    var notify: (_ title: String, _ body: String, _ view: String) -> Void = { _, _, _ in }
    private(set) var state = ServiceState.starting { didSet { if state != oldValue { changed() } } }
    private(set) var unread = 0 { didSet { if unread != oldValue { changed() } } }
    private var process: Process?, input: Pipe?, failures = 0, startedAt = Date.distantPast, stopping = false, restarting = false
    private static let healthyAfter: TimeInterval = 60, logLimit: UInt64 = 4_000_000

    func start() {
        guard process == nil, !stopping else { return }
        let process = Installation.process("monitor.mjs"), output = Pipe(), input = Pipe()
        process.environment = ProcessInfo.processInfo.environment.merging(["NEXUS_APP": "1", "HARNESS_MONITOR_MANAGED": "1"]) { $1 }
        process.standardOutput = output
        process.standardInput = input // the service ends when this closes, so it never outlives the app
        process.standardError = openLog()
        _ = LineReader(output.fileHandleForReading) { [weak self] line in if self?.report(line) == false { self?.writeLog(line) } }
        process.terminationHandler = { ended in DispatchQueue.main.async { MainActor.assumeIsolated { self.ended(ended) } } }
        startedAt = .now
        do { try process.run(); self.process = process; self.input = input }
        catch { retry("Nexus is not installed completely: \(error.localizedDescription)") }
    }

    /// A restart the user or an update asked for starts again at once.
    func restart() {
        failures = 0
        state = .starting
        if let process { restarting = true; process.terminate() } else { start() }
    }

    func stop(_ done: @escaping @MainActor @Sendable () -> Void) {
        stopping = true
        guard let process, process.isRunning else { return done() }
        process.terminationHandler = { _ in DispatchQueue.main.async(execute: done) }
        process.terminate()
        let pid = process.processIdentifier
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if process.isRunning { kill(pid, SIGKILL) } }
    }

    private func ended(_ ended: Process) {
        guard ended === process else { return }
        process = nil; input = nil
        guard !stopping else { return }
        if restarting { restarting = false; return start() }
        if Date.now.timeIntervalSince(startedAt) > Self.healthyAfter { failures = 0 }
        retry("The Nexus service stopped unexpectedly")
    }

    /// 1, 2, 4 seconds and so on, up to a minute.
    private func retry(_ reason: String) {
        failures += 1
        if failures > 1 { state = .problem(reason) } else { state = .starting }
        if failures == 3 { notify("Nexus has a problem", "\(reason). Nexus keeps trying to start it.", "updates") }
        let delay = min(60, pow(2, Double(failures - 1)))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in MainActor.assumeIsolated { self?.start() } }
    }

    private func report(_ line: String) -> Bool {
        guard line.hasPrefix("@"), let space = line.firstIndex(of: " "),
              let value = try? JSONSerialization.jsonObject(with: Data(line[line.index(after: space)...].utf8)) as? [String: Any] else { return false }
        switch line[..<space] {
        case "@ready": state = .running
        case "@changed": Changes.shared.announce(calls: (value["calls"] as? Bool) == true)
        case "@state": unread = value["unread"] as? Int ?? 0
        case "@notify": notify(value["title"] as? String ?? "Nexus", value["body"] as? String ?? "", value["view"] as? String ?? "updates")
        case "@control":
            let name = value["app"] as? String ?? "an app"
            notify("Nexus needs your permission to control \(name)", "\(Permissions.howToAllow) and \(name).", "updates")
        default: return false
        }
        return true
    }

    private func openLog() -> FileHandle? {
        let file = Installation.log, files = FileManager.default
        try? files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let size = try? files.attributesOfItem(atPath: file.path)[.size] as? UInt64, size > Self.logLimit {
            let previous = file.deletingPathExtension().appendingPathExtension("previous.log")
            try? files.removeItem(at: previous)
            try? files.moveItem(at: file, to: previous)
        }
        let descriptor = open(file.path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        return descriptor < 0 ? nil : FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    }

    private func writeLog(_ line: String) { try? openLog()?.write(contentsOf: Data((line + "\n").utf8)) }
}
