// Commands the Nexus service and tools call: each prints one JSON object, or an error on stderr.
import AppKit
import Vision

struct CommandError: LocalizedError { let errorDescription: String? }

func answer(_ work: () throws -> [String: Any]) -> Never {
    do {
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: try work()))
        exit(0)
    } catch {
        fputs(error.localizedDescription + "\n", stderr)
        exit(1)
    }
}

/// Text recognition on this Mac. Positions are pixels from the top left.
func recognizeText(in path: String) throws -> [String: Any] {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { throw CommandError(errorDescription: "The image could not be read") }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.automaticallyDetectsLanguage = true
    try VNImageRequestHandler(cgImage: image).perform([request])
    let width = Double(image.width), height = Double(image.height), limit = 2000
    // Vision goes from the bottom up; people read from the top down.
    let lines = (request.results ?? []).sorted { $0.boundingBox.maxY > $1.boundingBox.maxY }.compactMap { $0.topCandidates(1).first }
    var words: [[String: Any]] = [], truncated = false
    for (number, line) in lines.enumerated() {
        for word in line.string.split(separator: " ") {
            guard words.count < limit else { truncated = true; break }
            guard let box = try? line.boundingBox(for: word.startIndex..<word.endIndex)?.boundingBox else { continue }
            words.append(["text": String(word), "line": number, "left": (box.minX * width).rounded(), "top": ((1 - box.maxY) * height).rounded(),
                          "width": (box.width * width).rounded(), "height": (box.height * height).rounded()])
        }
    }
    return ["text": lines.map(\.string).joined(separator: "\n"), "words": words, "truncated": truncated, "language": "auto"]
}

/// Asks an app to quit as its Quit menu item does, so it can still ask about unsaved work, then opens it again.
func reopenApplication(processIdentifier: String) throws -> [String: Any] {
    guard let pid = pid_t(processIdentifier), let running = NSRunningApplication(processIdentifier: pid), let bundle = running.bundleURL
    else { throw CommandError(errorDescription: "That process is not an app with windows, so it cannot be reopened") }
    guard running.terminate() else { throw CommandError(errorDescription: "The app did not accept the request to quit") }
    let deadline = Date.now.addingTimeInterval(60)
    while !running.isTerminated {
        guard Date.now < deadline else { return ["state": "close_refused", "error": "The app is still open; it may be asking about unsaved work"] }
        RunLoop.current.run(until: .now.addingTimeInterval(0.1))
    }
    let settings = NSWorkspace.OpenConfiguration()
    settings.activates = false
    nonisolated(unsafe) var opened: pid_t?, failure: Error?
    let finished = DispatchSemaphore(value: 0)
    NSWorkspace.shared.openApplication(at: bundle, configuration: settings) { opened = $0?.processIdentifier; failure = $1; finished.signal() }
    guard finished.wait(timeout: .now() + 20) == .success, let opened else { throw failure ?? CommandError(errorDescription: "The app did not open again") }
    return ["state": "restarted", "new_pid": Int(opened)]
}

/// Whether macOS lets Nexus control an app. Only right for a process the Nexus service started.
func mayControl(processIdentifier: String) throws -> [String: Any] {
    guard let pid = pid_t(processIdentifier), let app = NSRunningApplication(processIdentifier: pid) else { throw CommandError(errorDescription: "That process is not an app") }
    return ["allowed": Permissions.mayControl(app), "app": app.localizedName ?? "this app"]
}
