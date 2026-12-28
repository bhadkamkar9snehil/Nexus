// The Nexus screens in the app's own window. The web view exists only while the window is open.
import AppKit
import WebKit

@MainActor final class ScreensWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private let service: Service
    private var window: NSWindow?, web: WKWebView?, route = "", theme: NSKeyValueObservation?
    init(service: Service) {
        self.service = service
        super.init()
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(screenChanged), name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
    }
    /// macOS draws the menu of a Dock app on the desktop of its window, so it stays invisible over another app's full screen.
    /// Without its window on the screen in front, minimized included, Nexus is therefore only a menu bar app.
    @objc private func screenChanged() {
        guard let window else { return }
        NSApp.setActivationPolicy(window.isVisible && !window.isMiniaturized && window.isOnActiveSpace ? .regular : .accessory)
    }
    func windowDidMiniaturize(_ notification: Notification) { screenChanged() }
    func windowDidDeminiaturize(_ notification: Notification) { screenChanged() }

    /// `route` is a page such as `inbox` or `settings`; empty shows the page that was open.
    func open(_ route: String = "") {
        if window == nil { create() }
        if !route.isEmpty { self.route = route }
        load()
        // Over another app's full screen macOS shows only an auxiliary window, and only while the app is not in the Dock yet.
        if window?.isVisible != true || window?.isOnActiveSpace != true {
            window?.orderOut(nil) // a window that stays on its desktop would pull the screen there
            NSApp.setActivationPolicy(.accessory)
            window?.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        }
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
        NSApp.setActivationPolicy(.regular)
        // The Dock keeps an old picture after an update brings a new icon, so it gets the current one.
        let icon = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
        icon.size = NSSize(width: 512, height: 512) // without a size it is 32 points, and the Dock stretches that
        NSApp.applicationIconImage = icon
        NSApp.activate()
        // Opened from the Dock, macOS can move to another desktop just after this; the window goes along.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { MainActor.assumeIsolated { [weak self] in
            if let window = self?.window, window.isVisible, !window.isMiniaturized, !window.isOnActiveSpace { window.orderOut(nil); window.makeKeyAndOrderFront(nil) }
        } }
    }

    /// Shows the screens as soon as the service answers.
    func serviceChanged() { if window != nil, service.state == .running, web?.url == nil { load() } }

    private func create() {
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .default()
        // The same calls the Windows app offers its screens (WebView2), so both use the same pages.
        settings.userContentController.addUserScript(WKUserScript(source: """
        (() => { const listeners = new Set(); window.chrome = { ...window.chrome, webview: {
          postMessage: message => webkit.messageHandlers.nexus.postMessage(JSON.stringify(message)),
          addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener) } };
          window.nexusReply = data => listeners.forEach(listener => listener({ data })); })();
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        settings.userContentController.add(self, name: "nexus")
        let web = WKWebView(frame: .zero, configuration: settings)
        web.customUserAgent = "Nexus NexusDesktop/1.0"
        web.navigationDelegate = self
        web.uiDelegate = self
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Nexus"
        window.minSize = NSSize(width: 720, height: 520)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
        window.contentView = web
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("Nexus")
        self.window = window
        self.web = web
        // The title bar follows the theme that was chosen in the page.
        theme = web.observe(\.underPageBackgroundColor) { [weak window] web, _ in
            MainActor.assumeIsolated {
                let light = web.underPageBackgroundColor.usingColorSpace(.deviceGray)?.whiteComponent ?? 1
                window?.appearance = NSAppearance(named: light < 0.5 ? .darkAqua : .aqua)
            }
        }
    }

    private func load() {
        guard let web, service.state == .running else { return }
        if web.url == nil { web.load(URLRequest(url: URL(string: Installation.address + "/" + (route.isEmpty ? "" : "#/" + route))!)) }
        else if !route.isEmpty, let page = try? JSONEncoder().encode("#/" + route) { web.evaluateJavaScript("location.hash = \(String(decoding: page, as: UTF8.self))") }
        route = ""
    }

    func windowWillClose(_ notification: Notification) {
        web?.configuration.userContentController.removeAllScriptMessageHandlers()
        web?.stopLoading()
        window?.contentView = nil
        window?.delegate = nil
        web = nil; window = nil
        NSApp.setActivationPolicy(.accessory)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1", let text = message.body as? String,
              let request = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
        if request["type"] as? String == "service.start" {
            service.restart()
            return reply(#"{"id":\#(request["id"] as? Int ?? 0),"ok":true,"message":"Service started."}"#)
        }
        // Keys and tokens go through standard input, never through an argument.
        let process = Installation.process("mac/host.mjs"), input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        _ = LineReader(output.fileHandleForReading) { [weak self] in self?.reply($0) }
        do {
            try process.run()
            try input.fileHandleForWriting.write(contentsOf: Data(text.utf8))
            try input.fileHandleForWriting.close()
        } catch { reply(#"{"id":\#(request["id"] as? Int ?? 0),"ok":false,"message":"Nexus could not run this action."}"#) }
    }
    private func reply(_ json: String) { web?.evaluateJavaScript("window.nexusReply(\(json))") }

    // Links to other places open in the browser; the window shows Nexus only.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, action.targetFrame?.isMainFrame != false else { return decisionHandler(.allow) }
        if url.absoluteString.hasPrefix(Installation.address + "/") && action.targetFrame != nil { return decisionHandler(.allow) }
        openOutside(url)
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openOutside(url) }
        return nil
    }
    private func openOutside(_ url: URL) { if ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) } }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in MainActor.assumeIsolated { if self?.web?.url == nil { self?.load() } } }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        completionHandler(panel.runModal() == .OK ? panel.urls : nil)
    }
}
