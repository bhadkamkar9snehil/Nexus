// Nexus for the Mac: the menu bar app that runs the Nexus service, and a few commands for things only a native program can do.
import AppKit

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "mcp": become("runtime/node", ["jev-use/start.mjs"])
case "cua":
    holdDriver()
    become("runtime/CuaDriver.app/Contents/MacOS/cua-driver", [], ["mcp", "--socket", Installation.data.appending(path: "cua-driver.sock").path] + arguments.dropFirst())
case "ocr": answer { try recognizeText(in: arguments.dropFirst().first ?? "") }
case "restart-app": answer { try reopenApplication(processIdentifier: arguments.dropFirst().first ?? "") }
case "permissions": answer { Permissions.current() }
case "may-control": answer { try mayControl(processIdentifier: arguments.dropFirst().first ?? "") }
default:
    if Installation.handOver() { exit(0) }
    let application = NSApplication.shared
    let delegate = NexusApplication()
    application.delegate = delegate
    application.setActivationPolicy(.accessory)
    application.run()
}
