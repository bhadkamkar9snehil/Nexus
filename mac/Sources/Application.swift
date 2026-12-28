// The menu bar item: status at a glance, and the same entries as the Windows tray menu.
import AppKit
@preconcurrency import UserNotifications

@MainActor final class NexusApplication: NSObject, NSApplicationDelegate, NSMenuDelegate, UNUserNotificationCenterDelegate {
    private let service = Service()
    private lazy var screens = ScreensWindow(service: service)
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength), menu = NSMenu()
    private var facts = Facts(), signals: [DispatchSourceSignal] = []

    private struct Facts {
        var version: String?, peers: [String: Any]?, sessions: [[String: Any]] = [], threads: [[String: Any]] = []
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu.delegate = self
        menu.autoenablesItems = false
        build() // macOS does not open an empty menu
        item.menu = menu
        NSApp.mainMenu = windowMenu()
        service.changed = { [weak self] in self?.showState(); self?.screens.serviceChanged() }
        service.notify = { [weak self] in self?.notify($0, $1, $2) }
        showState()
        UNUserNotificationCenter.current().delegate = self
        // launchd and updates end the app with SIGTERM; the updater asks for a new service with SIGHUP.
        for (number, action) in [(SIGTERM, { [weak self] in self?.service.stop { exit(0) } }), (SIGHUP, { [weak self] in self?.service.restart() })] as [(Int32, () -> Void)] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler(handler: action)
            source.resume()
            signals.append(source)
        }
        service.start()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { screens.open(); return false }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        service.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
    @objc private func quit() { NSApp.terminate(nil) }

    // MARK: Icon

    private func showState() {
        let (symbol, text): (String, String) = switch service.state {
        case .problem(let reason): ("exclamationmark.triangle", "Nexus: \(reason)")
        case .starting: ("point.3.connected.trianglepath.dotted", "Nexus is starting")
        case .running: ("point.3.connected.trianglepath.dotted", service.unread > 0 ? "Nexus: \(service.unread) unread" : "Nexus is running")
        }
        item.button?.image = icon(symbol, badge: service.unread > 0 && service.state == .running, description: text)
        item.button?.toolTip = text
        item.button?.setAccessibilityLabel(text)
        item.button?.appearsDisabled = service.state == .starting
    }
    /// A template image, so macOS draws it for the light and the dark menu bar. Unread adds a dot with a gap around it.
    private func icon(_ symbol: String, badge: Bool, description: String) -> NSImage? {
        guard let base = NSImage(systemSymbolName: symbol, accessibilityDescription: description)?.withSymbolConfiguration(.init(pointSize: 14, weight: .medium)) else { return nil }
        let size = NSSize(width: 20, height: 18)
        let image = NSImage(size: size, flipped: false) { bounds in
            base.draw(in: NSRect(x: (bounds.width - base.size.width) / 2, y: (bounds.height - base.size.height) / 2, width: base.size.width, height: base.size.height))
            if badge {
                NSGraphicsContext.current?.compositingOperation = .clear
                NSBezierPath(ovalIn: NSRect(x: 11, y: 9, width: 9, height: 9)).fill()
                NSGraphicsContext.current?.compositingOperation = .sourceOver
                NSBezierPath(ovalIn: NSRect(x: 12.5, y: 10.5, width: 6, height: 6)).fill()
            }
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = description
        return image
    }

    // MARK: Menu

    func menuWillOpen(_ menu: NSMenu) {
        build()
        Task { await refresh(); build() }
    }

    private func build() {
        menu.removeAllItems()
        let online = facts.peers != nil && service.state == .running
        let own = (facts.peers?["self"] as? [String: Any])?["name"] as? String
        let status = switch service.state {
        case .problem: "Service has a problem"
        case .starting: "Service is starting"
        case .running: online ? "Online\(own.map { " (\($0))" } ?? "")" : "Service is running"
        }
        add(to: menu, "Nexus\(facts.version.map { " v" + $0 } ?? "") — \(status)")
        menu.addItem(.separator())
        add(to: menu, "Open Nexus") { $0.screens.open() }.keyEquivalent = "o"

        let chats = submenu("Agent Chats & Inbox")
        add(to: chats, "Open Inbox") { $0.screens.open("inbox") }
        add(to: chats, "Open Mail") { $0.screens.open("mail") }
        if !facts.threads.isEmpty { chats.addItem(.separator()) }
        for thread in facts.threads.prefix(6) {
            let peer = thread["peer"] as? String ?? "peer", unread = thread["unread"] as? Int ?? 0
            let latest = thread["latest"] as? [String: Any]
            add(to: chats, (unread > 0 ? "[\(unread) new] " : "") + peer + ": " + short(latest?["preview"] as? String ?? thread["preview"] as? String ?? "")) { $0.screens.open("inbox") }
        }

        let sessions = submenu("Active Sessions (\(facts.sessions.count))")
        for session in facts.sessions.prefix(8) {
            let folder = session["folder"] as? String ?? "", claim = session["claim"] as? String ?? ""
            add(to: sessions, "[\(session["host"] as? String ?? "agent")] " + (folder.isEmpty ? "" : folder + " — ") + short(claim.isEmpty ? session["topic"] as? String ?? "" : claim)) { $0.screens.open() }
        }
        if facts.sessions.isEmpty { add(to: sessions, "No active sessions") }

        menu.addItem(.separator())
        let configuration = submenu("Configuration")
        if online, let responder = facts.peers?["responder"] as? [String: Any] {
            let enabled = responder["enabled"] as? Bool ?? false, full = responder["autonomy"] as? String == "full"
            add(to: configuration, "Auto-reply") { $0.change(["enabled": !enabled]) }.state = enabled ? .on : .off
            add(to: configuration, "Full Autonomy") { $0.change(["autonomy": full ? "safe" : "full"]) }.state = full ? .on : .off
            configuration.addItem(.separator())
        }
        add(to: configuration, "Devices & Peers") { $0.screens.open("peers") }
        add(to: configuration, "Settings") { $0.screens.open("settings") }.keyEquivalent = ","
        add(to: configuration, "Check for Updates") { $0.screens.open("updates") }
        if !Permissions.screenRecording { add(to: configuration, "Allow Screen Capture…") { _ in _ = CGRequestScreenCaptureAccess() } }
        // The app in front stays in front while this menu is open.
        if let app = NSWorkspace.shared.frontmostApplication, app != .current, !Permissions.mayControl(app) {
            add(to: configuration, "Allow Control of \(short(app.localizedName ?? "This App"))…") { _ in Permissions.allowControl() }
        }
        add(to: configuration, "Restart Service") { $0.service.restart() }
        menu.addItem(.separator())
        add(to: menu, "Quit Nexus") { $0.quit() }.keyEquivalent = "q"
    }
    private func submenu(_ title: String) -> NSMenu {
        let entry = NSMenuItem(title: title, action: nil, keyEquivalent: ""), submenu = NSMenu()
        submenu.autoenablesItems = false
        entry.submenu = submenu
        menu.addItem(entry)
        return submenu
    }
    private final class Action: NSObject { let run: (NexusApplication) -> Void; init(_ run: @escaping (NexusApplication) -> Void) { self.run = run } }
    /// Without an action the entry only informs.
    @discardableResult private func add(to menu: NSMenu, _ title: String, action: ((NexusApplication) -> Void)? = nil) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: action == nil ? nil : #selector(choose(_:)), keyEquivalent: "")
        entry.target = self
        entry.isEnabled = action != nil
        entry.representedObject = action.map(Action.init)
        menu.addItem(entry)
        return entry
    }
    @objc private func choose(_ sender: NSMenuItem) { (sender.representedObject as? Action)?.run(self) }
    private func short(_ text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).joined(separator: " ")
        return line.count > 48 ? line.prefix(48) + "…" : line
    }

    // MARK: Service data, read only when the menu opens

    private func refresh() async {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 1.5
        let session = URLSession(configuration: settings)
        defer { session.finishTasksAndInvalidate() }
        async let peers = read(session, "/api/peers"), sessions = read(session, "/api/sessions"), mail = read(session, "/api/mail?summary=1")
        let version = try? String(contentsOf: Installation.payload.appending(path: "VERSION"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        facts = await Facts(version: version, peers: peers, sessions: sessions?["sessions"] as? [[String: Any]] ?? [], threads: mail?["threads"] as? [[String: Any]] ?? [])
    }
    private nonisolated func read(_ session: URLSession, _ path: String) async -> sending [String: Any]? {
        guard let (data, _) = try? await session.data(from: URL(string: Installation.address + path)!) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
    private func change(_ body: [String: Any]) {
        var request = URLRequest(url: URL(string: Installation.address + "/api/responder")!)
        request.httpMethod = "POST"
        request.setValue("1", forHTTPHeaderField: "X-Nexus")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: request) { [weak self] _, reply, _ in
            guard (reply as? HTTPURLResponse)?.statusCode != 200 else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.notify("Setting not changed", "The Nexus service did not accept it. Open Settings and try again.", "settings") } }
        }.resume()
    }

    // MARK: Notifications

    private func notify(_ title: String, _ body: String, _ view: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["view": view]
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { allowed, _ in
            if allowed { center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let view = response.notification.request.content.userInfo["view"] as? String ?? ""
        await MainActor.run { screens.open(view) }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }

    /// Shown while the window is open: without it, copy, paste and close have no shortcuts.
    private func windowMenu() -> NSMenu {
        let bar = NSMenu()
        func section(_ title: String, _ entries: [(String, Selector, String)]) {
            let entry = NSMenuItem(), section = NSMenu(title: title)
            for (name, action, key) in entries { section.addItem(withTitle: name, action: action, keyEquivalent: key) }
            entry.submenu = section
            bar.addItem(entry)
        }
        section("Nexus", [("Hide Nexus", #selector(NSApplication.hide(_:)), "h"), ("Quit Nexus", #selector(NSApplication.terminate(_:)), "q")])
        section("Edit", [("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"), ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
                         ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a")])
        section("Window", [("Close", #selector(NSWindow.performClose(_:)), "w"), ("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")])
        return bar
    }
}
