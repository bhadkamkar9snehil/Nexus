// Where Nexus is on this Mac. Each version has its own folder and `current` points at the one in use, so an update never changes the
// files of an agent connection that is still open.
import AppKit
import ApplicationServices

enum Installation {
    static let data = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Application Support/Nexus")
    static let log = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/Nexus/service.log")
    static let address = "http://127.0.0.1:" + (ProcessInfo.processInfo.environment["NEXUS_MONITOR_PORT"] ?? "8769")
    /// Resolved each time: an update changes it while the app runs.
    static var payload: URL { data.appending(path: "versions/current").resolvingSymlinksInPath() }
    static var node: URL { payload.appending(path: "runtime/node") }

    /// macOS can open the app itself, for example after a permission was given. The login item then runs it, so there is never a second copy.
    static func handOver() -> Bool {
        let name = "app.nexus.harness", launchctl = Process()
        guard ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] != name else { return false }
        launchctl.executableURL = URL(filePath: "/bin/launchctl")
        launchctl.arguments = ["kickstart", "gui/\(getuid())/\(name)"]
        launchctl.standardError = FileHandle.nullDevice
        guard (try? launchctl.run()) != nil else { return false }
        launchctl.waitUntilExit()
        return launchctl.terminationStatus == 0
    }

    static func process(_ script: String, _ arguments: [String] = []) -> Process {
        let process = Process(), folder = payload
        process.executableURL = folder.appending(path: "runtime/node")
        process.arguments = [folder.appending(path: script).path] + arguments
        process.currentDirectoryURL = data
        return process
    }
}

enum Permissions {
    /// Since macOS 27.3 a person allows control of each app separately, so Nexus asks only for the app it is about to use.
    static func mayControl(_ app: NSRunningApplication) -> Bool {
        var options: [String: Any] = [:]
        if #available(macOS 27.3, *), let name = app.bundleIdentifier { options[kAXTrustedCheckOptionTargetBundleIdentifier as String] = name }
        return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
    static let howToAllow = "In System Settings > Privacy & Security > System & App Protection Override, click +, choose Nexus, then Choose Apps"
    /// macOS 27.3 has no question for this, so the person adds Nexus on the page itself. Older versions ask.
    static func allowControl() {
        if #available(macOS 27.3, *) { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility")!) }
        else { _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary) }
    }
    /// Only the person can change the answer that macOS remembers, on the page of Nexus itself.
    static func allowNotifications() { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.nexus.harness")!) }
    static var screenRecording: Bool { CGPreflightScreenCaptureAccess() }
    static func current() -> [String: Any] { ["accessibility": AXIsProcessTrusted(), "screen_recording": screenRecording] }
}

/// `Nexus mcp` and `Nexus cua`: becomes the program that serves one agent, so there is exactly one process for each connection.
func become(_ program: String, _ files: [String], _ options: [String] = []) -> Never {
    let payload = Installation.payload
    let command = ([program] + files).map { payload.appending(path: $0).path } + options
    var pointers = command.map { strdup($0) } + [nil]
    execv(command[0], &pointers)
    fputs("Nexus is not installed completely: \(String(cString: strerror(errno)))\n", stderr)
    exit(1)
}

/// Asks the Nexus service to start the Cua driver and waits until it runs. The connection stays open when this process becomes the
/// driver's client, and ends with it: that is how the service knows the driver is in use.
func holdDriver() {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let path = Installation.data.appending(path: "cua.sock").path
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8.prefix($0.count - 1)) }
    // The service may just be restarting, for example after an update.
    for _ in 0..<60 {
        let line = socket(AF_UNIX, SOCK_STREAM, 0)
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(line, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        var ready: UInt8 = 0
        if connected == 0, read(line, &ready, 1) == 1 { return }
        close(line)
        usleep(250_000)
    }
    fputs("The Nexus app did not start the desktop driver. Open Nexus and try again.\n", stderr)
    exit(1)
}
