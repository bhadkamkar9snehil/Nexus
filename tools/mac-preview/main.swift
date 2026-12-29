// Shows one page of the Mac app with the data of a service, and saves a picture of it. For development and the documentation.
//   NEXUS_MONITOR_PORT=8899 dist/nexus-preview <address> <picture.png> [light|dark] [width] [height] [seconds]
//   NEXUS_MONITOR_PORT=8899 dist/nexus-preview <address>                    keeps the window open
// Start tools/mac-preview/fixtures.mjs first; it serves made-up data on that port.
import AppKit
import SwiftUI

let given = Array(CommandLine.arguments.dropFirst())
guard ProcessInfo.processInfo.environment["NEXUS_MONITOR_PORT"] != nil else { fputs("Set NEXUS_MONITOR_PORT to the port of the made-up data.\n", stderr); exit(2) }
func argument(_ index: Int, _ fallback: String) -> String { given.count > index ? given[index] : fallback }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.appearance = NSAppearance(named: argument(2, "light") == "dark" ? .darkAqua : .aqua)
API.hostStandIn = { request in
    switch request["type"].string {
    case "updates.list": try! JSON(parsing: ###"{"ok":true,"current":"1.48.0","tokenSaved":true,"autoUpdate":true,"autoUpdateAvailable":true,"sources":{"github":{"ok":true},"gitlab":{"ok":true}},"releases":[{"tag":"v1.49.0","name":"1.49.0","date":"2026-12-28T10:00:00Z","notes":"## What's new\n- Faster search\n- Native Mac pages","source":"gitlab","installable":true,"isCurrent":false,"newer":true},{"tag":"v1.48.0","name":"1.48.0","date":"2026-12-20T10:00:00Z","notes":"## What's new\n- Five places","source":"github","installable":true,"isCurrent":true,"newer":false}]}"###)
    case "updates.webhook": ["ok": true, "url": "http://100.64.0.1:8770/gitlab-webhook", "secret": "made-up-secret"]
    default: try! JSON(parsing: ###"{"ok":true,"info":{"root":"/Applications/Nexus","keySaved":true,"tools":["browse_website","operate_app"],"keys":["second"],"mapping":{"browse_website":"second"}}}"###)
    }
}
let router = Router(), status = ServiceStatus()
status.state = .running
status.silenced = ProcessInfo.processInfo.environment["SILENCED"] != nil // as when notifications are off
router.open(address: argument(0, ""))
let content = NSHostingController(rootView: MainView(router: router, status: status))
content.sceneBridgingOptions = [.all]
let window = NSWindow(contentRect: .zero, styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
window.contentViewController = content
window.toolbarStyle = .unified
window.titleVisibility = .hidden
window.setContentSize(NSSize(width: Double(argument(3, "1240"))!, height: Double(argument(4, "820"))!))
if given.count < 2 { window.center(); window.makeKeyAndOrderFront(nil); app.setActivationPolicy(.regular); app.activate() }
else {
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000)) // off every screen: nobody is disturbed
    window.orderBack(nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + Double(argument(5, "2.5"))!) {
        MainActor.assumeIsolated {
            let frame = window.contentView!.superview!
            guard let picture = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { exit(1) }
            frame.cacheDisplay(in: frame.bounds, to: picture)
            try! picture.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: given[1]))
            exit(0)
        }
    }
}
app.run()
