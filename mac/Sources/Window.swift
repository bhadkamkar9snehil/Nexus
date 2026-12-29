// The Nexus window. Its views and their reads exist only while it is open.
import AppKit
import SwiftUI

@MainActor final class ScreensWindow: NSObject, NSWindowDelegate {
    private let service: Service, status = ServiceStatus()
    let router = Router()
    /// macOS does not show the notifications of Nexus.
    var silenced: Bool { get { status.silenced } set { if status.silenced != newValue { status.silenced = newValue } } }
    private var window: NSWindow?, appearance: NSKeyValueObservation?
    init(service: Service) {
        self.service = service
        super.init()
        for key in Self.iconStyle { UserDefaults.standard.addObserver(self, forKeyPath: key, context: nil) }
        appearance = NSApp.observe(\.effectiveAppearance) { [weak self] _, _ in DispatchQueue.main.async { MainActor.assumeIsolated { self?.showDockIcon() } } }
    }
    /// The Dock keeps an old picture after an update brings a new icon, so it gets the current one. That picture is fixed:
    /// it is made again when the icon style in System Settings > Appearance changes, or light turns to dark.
    private func showDockIcon() {
        let icon = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
        icon.size = NSSize(width: 512, height: 512) // without a size it is 32 points, and the Dock stretches that
        NSApp.applicationIconImage = icon
    }
    private static let iconStyle = ["AppleIconAppearanceTheme", "AppleIconAppearanceTintColor", "AppleIconAppearanceCustomTintColor"]
    nonisolated override func observeValue(forKeyPath keyPath: String?, of object: Any?, change: [NSKeyValueChangeKey: Any]?, context: UnsafeMutableRawPointer?) {
        // macOS needs a moment to use the new style.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { MainActor.assumeIsolated { [weak self] in self?.showDockIcon() } }
    }
    /// macOS draws the menu of a Dock app on the desktop of its window, so over another app's full screen it stays invisible.
    /// Only then does Nexus leave the Dock, for as long as its menu is open. Changing desktops or minimizing leaves the Dock alone.
    func leaveDockForMenu() -> Bool {
        guard let window, NSApp.activationPolicy() == .regular, !NSApp.isActive, window.isMiniaturized || !window.isOnActiveSpace, Self.fullScreenInFront() else { return false }
        NSApp.setActivationPolicy(.accessory)
        return true
    }
    func returnToDock() { if window != nil { NSApp.setActivationPolicy(.regular) } }
    /// A normal desktop shows its wallpaper in a window behind everything; a full-screen app has none.
    private static func fullScreenInFront() -> Bool {
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        let wallpaper = Set(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.wallpaper.agent").map(\.processIdentifier))
        return !windows.isEmpty && !windows.contains { wallpaper.contains($0[kCGWindowOwnerPID as String] as? pid_t ?? 0) }
    }

    /// `route` is a page such as `messages` or `settings/updates`; empty shows the page that was open.
    func open(_ route: String = "") {
        if window == nil { create() }
        if !route.isEmpty { router.open(address: route) }
        guard let window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        if !window.styleMask.contains(.fullScreen), !window.isVisible || !window.isOnActiveSpace {
            window.orderOut(nil) // a window that stays on its desktop would pull the screen there
            // Over another app's full screen macOS shows only an auxiliary window, and only while the app is not in the Dock yet.
            // Leaving the Dock costs the focus, so only then. An auxiliary window has no full screen of its own: `takeFocus` ends that.
            if Self.fullScreenInFront() {
                NSApp.setActivationPolicy(.accessory)
                window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            } else { window.collectionBehavior = Self.normal }
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.setActivationPolicy(.regular)
        showDockIcon()
        takeFocus()
        // Opened from the Dock, macOS can move to another desktop just after this; the window goes along.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { MainActor.assumeIsolated { [weak self] in
            guard let self, let window = self.window, window.isVisible, !window.isMiniaturized, !window.styleMask.contains(.fullScreen), !window.isOnActiveSpace else { return }
            window.orderOut(nil); window.makeKeyAndOrderFront(nil)
        } }
    }
    private static let normal: NSWindow.CollectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
    /// Somebody asked for this window. `activate()` alone only requests the focus, and macOS refuses that to an app that just joined the Dock;
    /// the window would then be in front but ignore clicks.
    private func takeFocus() {
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.async { MainActor.assumeIsolated { [weak self] in
            if !NSApp.isActive { NSApp.activate(ignoringOtherApps: true) }
            self?.window?.makeKey()
            self?.window?.collectionBehavior = Self.normal // it is on the screen now and stays there
        } }
    }

    /// An update ends the app and starts the new one. The window comes back on the same page, and takes the keyboard only if it had it.
    func remember() {
        guard let window else { return }
        UserDefaults.standard.set(["at": Date(), "page": router.route.address, "front": NSApp.isActive, "minimized": window.isMiniaturized], forKey: "window")
    }
    func openAgain() {
        let last = UserDefaults.standard.dictionary(forKey: "window")
        UserDefaults.standard.removeObject(forKey: "window")
        guard let last, let at = last["at"] as? Date, -at.timeIntervalSinceNow < 120 else { return }
        let page = last["page"] as? String ?? ""
        if last["front"] as? Bool == true { return open(page) }
        create()
        router.open(address: page)
        if last["minimized"] as? Bool == true { window?.miniaturize(nil) } else { window?.orderBack(nil) }
        returnToDock()
        showDockIcon()
    }

    func serviceChanged() {
        if service.state == .running, status.state != .running { Changes.shared.announce() }
        status.state = service.state
    }

    /// Puts the cursor in the search field of the page, if it has one.
    func find() {
        guard let window, let field = window.toolbar?.items.lazy.compactMap({ $0 as? NSSearchToolbarItem }).first else { return NSSound.beep() }
        field.beginSearchInteraction()
    }

    private func create() {
        status.restart = { [weak self] in self?.service.restart() }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Nexus"
        window.isReleasedWhenClosed = false
        window.collectionBehavior = Self.normal
        window.toolbarStyle = .unified
        window.titleVisibility = .hidden // the chosen tab says it
        let content = NSHostingController(rootView: MainView(router: router, status: status))
        content.sizingOptions = [.minSize]
        content.sceneBridgingOptions = [.all] // the title and the toolbar of the view become those of the window
        window.contentViewController = content
        window.setContentSize(NSSize(width: 1240, height: 820))
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("Nexus")
        self.window = window
        Changes.shared.visible = true
    }

    /// Nothing is read for a window nobody can see.
    func windowDidChangeOcclusionState(_ notification: Notification) { Changes.shared.visible = window?.occlusionState.contains(.visible) == true }
    func windowWillClose(_ notification: Notification) {
        window?.contentViewController = nil // ends the reads of the page
        window?.delegate = nil
        window = nil
        NSApp.setActivationPolicy(.accessory)
        // The pages leave more than half of their memory reserved but unused; macOS gets it back once they are gone.
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { MainActor.assumeIsolated { [weak self] in
            if self?.window == nil { URLCache.shared.removeAllCachedResponses(); malloc_zone_pressure_relief(nil, 0) }
        } }
    }
}
