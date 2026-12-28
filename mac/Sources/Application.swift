// The menu bar item: status, computers, sessions and tool calls at a glance, and the entries of the Windows tray menu.
import AppKit
@preconcurrency import UserNotifications

@MainActor final class NexusApplication: NSObject, NSApplicationDelegate, NSMenuDelegate, UNUserNotificationCenterDelegate {
    private let service = Service()
    private lazy var screens = ScreensWindow(service: service)
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength), menu = NSMenu()
    private var facts = Facts(), signals: [DispatchSourceSignal] = []

    private struct Facts {
        var version: String?, peers: [String: Any]?, sessions: [[String: Any]] = [], threads: [[String: Any]] = [], calls: [[String: Any]] = []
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
        buildStatus(online)
        menu.addItem(.separator())
        add(to: menu, "Open Nexus", tile("macwindow", .systemBlue)) { $0.screens.open() }.keyEquivalent = "o"
        buildInbox()
        buildSessions()
        buildCalls()
        if online { buildComputers() }
        menu.addItem(.separator())
        buildConfiguration(online)
        menu.addItem(.separator())
        add(to: menu, "Quit Nexus", tile("power", .systemGray)) { $0.quit() }.keyEquivalent = "q"
    }
    private func buildStatus(_ online: Bool) {
        let own = (facts.peers?["self"] as? [String: Any])?["name"] as? String
        let (state, color): (String, NSColor) = switch service.state {
        case .problem(let reason): (short(reason), .systemRed)
        case .starting: ("Service is starting", .systemOrange)
        case .running: (online ? "Online" : "Service is running", .systemGreen)
        }
        let header = add(to: menu, "Nexus", tile("point.3.connected.trianglepath.dotted", color)) { $0.screens.open("updates") }
        explain(header, [state, own, facts.version.map { "v" + $0 }].compactMap { $0 }.joined(separator: " · "))
    }
    private func buildInbox() {
        let chats = submenu("Agent Chats & Inbox", tile("bubble.left.and.bubble.right.fill", .systemIndigo), count: service.unread)
        add(to: chats, "Open Inbox", tile("tray.full.fill", .systemIndigo)) { $0.screens.open("inbox") }
        add(to: chats, "Open Mail", tile("envelope.fill", .systemBlue)) { $0.screens.open("mail") }
        if !facts.threads.isEmpty { chats.addItem(.sectionHeader(title: "Latest messages")) }
        for thread in facts.threads.prefix(6) {
            let latest = thread["latest"] as? [String: Any], unread = thread["unread"] as? Int ?? 0
            let entry = add(to: chats, thread["peer"] as? String ?? "peer", tile("desktopcomputer", unread > 0 ? .systemIndigo : .systemGray)) { $0.screens.open("inbox") }
            explain(entry, [ago(latest?["at"]), short(latest?["preview"] as? String ?? thread["preview"] as? String ?? "", 36)].compactMap { $0 }.joined(separator: " · "))
            if unread > 0 { entry.badge = NSMenuItemBadge(count: unread) }
        }
    }
    private func buildSessions() {
        let sessions = submenu("Active Sessions", tile("sparkles", .systemOrange), count: facts.sessions.count)
        for session in facts.sessions.prefix(8) {
            let host = session["host"] as? String ?? "agent"
            // The topic can be a text the agent was started with, so what the session reports itself comes first.
            let about = ["claim", "summary", "topic"].compactMap { session[$0] as? String }.first { !$0.isEmpty } ?? "Session"
            let entry = add(to: sessions, short(about), tile("sparkle", Self.agents[host] ?? .systemPurple)) { $0.screens.open() }
            explain(entry, [host.capitalized, session["folder"] as? String, ago(session["at"])].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
        }
        if facts.sessions.isEmpty { add(to: sessions, "No active sessions") }
    }
    private static let agents: [String: NSColor] = ["claude": .systemOrange, "codex": .systemTeal, "chatgpt": .systemTeal, "antigravity": .systemBlue]
    private func buildCalls() {
        let calls = submenu("Latest Tool Calls", tile("bolt.fill", .systemYellow))
        for call in facts.calls {
            let status = call["status"] as? String ?? ""
            let (symbol, color): (String, NSColor) = switch status {
            case "passed": ("checkmark", .systemGreen)
            case "running": ("hourglass", .systemBlue)
            case "blocked": ("hand.raised.fill", .systemOrange)
            case "failed", "error": ("xmark", .systemRed)
            default: ("minus", .systemGray)
            }
            let entry = add(to: calls, call["tool"] as? String ?? "Tool", tile(symbol, color)) { $0.screens.open("overview") }
            explain(entry, [status.capitalized, (call["ms"] as? NSNumber).map { "\($0.intValue) ms" }, call["peer"] as? String, ago(call["started"])].compactMap { $0 }.joined(separator: " · "))
        }
        if facts.calls.isEmpty { add(to: calls, "No calls yet") }
    }
    private func buildComputers() {
        let peers = facts.peers?["peers"] as? [[String: Any]] ?? []
        menu.addItem(.sectionHeader(title: "Computers"))
        for peer in peers.prefix(6) {
            let online = peer["online"] as? Bool ?? false, route = peer["route"] as? String
            let entry = add(to: menu, peer["name"] as? String ?? "Computer", tile("desktopcomputer", online ? .systemGreen : .systemGray)) { $0.screens.open("peers") }
            explain(entry, [online ? "Online" : "Offline", online ? route?.capitalized : nil].compactMap { $0 }.joined(separator: " · "))
        }
        if peers.isEmpty { add(to: menu, "Pair a Computer…", tile("plus", .systemGreen)) { $0.screens.open("peers") } }
    }
    private func buildConfiguration(_ online: Bool) {
        let configuration = submenu("Configuration", tile("gearshape.fill", .systemGray))
        if online, let responder = facts.peers?["responder"] as? [String: Any] {
            let enabled = responder["enabled"] as? Bool ?? false, full = responder["autonomy"] as? String == "full"
            add(to: configuration, "Auto-reply", tile("arrowshape.turn.up.left.fill", .systemGreen)) { $0.change(["enabled": !enabled]) }.state = enabled ? .on : .off
            add(to: configuration, "Full Autonomy", tile("wand.and.stars", .systemPurple)) { $0.change(["autonomy": full ? "safe" : "full"]) }.state = full ? .on : .off
            configuration.addItem(.separator())
        }
        add(to: configuration, "Devices & Peers", tile("laptopcomputer.and.iphone", .systemTeal)) { $0.screens.open("peers") }
        add(to: configuration, "Settings", tile("gearshape.fill", .systemGray)) { $0.screens.open("settings") }.keyEquivalent = ","
        add(to: configuration, "Check for Updates", tile("arrow.down", .systemBlue)) { $0.screens.open("updates") }
        if !Permissions.screenRecording { add(to: configuration, "Allow Screen Capture…", tile("camera.viewfinder", .systemOrange)) { _ in _ = CGRequestScreenCaptureAccess() } }
        // The app in front stays in front while this menu is open.
        if let app = NSWorkspace.shared.frontmostApplication, app != .current, !Permissions.mayControl(app) {
            add(to: configuration, "Allow Control of \(short(app.localizedName ?? "This App"))…", tile("cursorarrow.click", .systemOrange)) { _ in Permissions.allowControl() }
        }
        add(to: configuration, "Restart Service", tile("arrow.clockwise", .systemRed)) { $0.service.restart() }
    }
    /// A white symbol on a coloured tile, as in System Settings. The system colours adapt to light and dark.
    private func tile(_ symbol: String, _ color: NSColor) -> NSImage? {
        let white = NSImage.SymbolConfiguration(pointSize: 11, weight: .semibold).applying(.init(paletteColors: [.white]))
        guard let glyph = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(white) else { return nil }
        return NSImage(size: NSSize(width: 20, height: 20), flipped: false) { bounds in
            color.setFill()
            NSBezierPath(roundedRect: bounds, xRadius: 5, yRadius: 5).fill()
            let scale = min(1, 14 / max(glyph.size.width, glyph.size.height)), size = NSSize(width: glyph.size.width * scale, height: glyph.size.height * scale)
            glyph.draw(in: NSRect(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height))
            return true
        }
    }
    private func show(_ image: NSImage?, on entry: NSMenuItem) {
        entry.image = image
        if #available(macOS 27, *) { entry.preferredImageVisibility = .visible } // macOS 27 hides menu images unless asked
    }
    private func explain(_ entry: NSMenuItem, _ text: String) {
        if #available(macOS 14.4, *) { entry.subtitle = text } else { entry.toolTip = text }
    }
    private func ago(_ milliseconds: Any?) -> String? {
        guard let at = (milliseconds as? NSNumber)?.doubleValue else { return nil }
        let date = Date(timeIntervalSince1970: at / 1000), formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return date.timeIntervalSinceNow > -60 ? "Just now" : formatter.localizedString(for: date, relativeTo: .now)
    }
    private func submenu(_ title: String, _ image: NSImage?, count: Int = 0) -> NSMenu {
        let entry = NSMenuItem(title: title, action: nil, keyEquivalent: ""), submenu = NSMenu()
        submenu.autoenablesItems = false
        show(image, on: entry)
        if count > 0 { entry.badge = NSMenuItemBadge(count: count) }
        entry.submenu = submenu
        menu.addItem(entry)
        return submenu
    }
    private final class Action: NSObject { let run: (NexusApplication) -> Void; init(_ run: @escaping (NexusApplication) -> Void) { self.run = run } }
    /// Without an action the entry only informs.
    @discardableResult private func add(to menu: NSMenu, _ title: String, _ image: NSImage? = nil, action: ((NexusApplication) -> Void)? = nil) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: action == nil ? nil : #selector(choose(_:)), keyEquivalent: "")
        show(image, on: entry)
        entry.target = self
        entry.isEnabled = action != nil
        entry.representedObject = action.map(Action.init)
        menu.addItem(entry)
        return entry
    }
    @objc private func choose(_ sender: NSMenuItem) { (sender.representedObject as? Action)?.run(self) }
    /// One line without Markdown marks.
    private func short(_ text: String, _ length: Int = 48) -> String {
        var line = text.split(whereSeparator: \.isNewline).joined(separator: " ")
        for (mark, plain) in [("\\[([^\\]]*)\\]\\([^)]*\\)", "$1"), ("\\*\\*|`|^#+ ", "")] { line = line.replacingOccurrences(of: mark, with: plain, options: .regularExpression) }
        return line.count > length ? line.prefix(length) + "…" : line
    }

    // MARK: Service data, read only when the menu opens

    private func refresh() async {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 1.5
        let session = URLSession(configuration: settings)
        defer { session.finishTasksAndInvalidate() }
        async let peers = read(session, "/api/peers"), sessions = read(session, "/api/sessions"), mail = read(session, "/api/mail?summary=1"), calls = readCalls(session)
        let version = try? String(contentsOf: Installation.payload.appending(path: "VERSION"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        facts = await Facts(version: version, peers: peers, sessions: sessions?["sessions"] as? [[String: Any]] ?? [], threads: mail?["threads"] as? [[String: Any]] ?? [], calls: calls)
    }
    private nonisolated func read(_ session: URLSession, _ path: String) async -> sending [String: Any]? {
        guard let (data, _) = try? await session.data(from: URL(string: Installation.address + path)!) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
    private nonisolated func readCalls(_ session: URLSession) async -> sending [[String: Any]] {
        guard let (data, _) = try? await session.data(from: URL(string: Installation.address + "/runs")!) else { return [] }
        let calls = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        return Array((calls ?? []).filter { $0["backend"] as? String != "peer" }.prefix(8)) // messages have their own entry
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
