import SwiftUI

struct ReleaseEntry: Decodable, Sendable { var tag: String, date: String?, notes: String?, source: String?, installable: Bool?, isCurrent: Bool?, newer: Bool? }

/// One row per version; GitLab and GitHub publish the same ones.
struct ReleaseVersion: Identifiable {
    var tag: String, date = "", notes = "", isCurrent = false, newer = false, entries: [ReleaseEntry] = []
    var id: String { tag }
    var installable: [ReleaseEntry] { entries.filter { $0.installable == true } }
    var preferred: ReleaseEntry? { installable.first { $0.source == "gitlab" } ?? installable.first }
    var number: String { ReleaseVersion.plain(tag) }
    static func plain(_ tag: String) -> String { tag.hasPrefix("v") ? String(tag.dropFirst()) : tag }
    static func group(_ releases: [ReleaseEntry]) -> [ReleaseVersion] {
        var groups: [ReleaseVersion] = [], at: [String: Int] = [:]
        for entry in releases {
            let index = at[entry.tag] ?? groups.count
            if index == groups.count { groups.append(ReleaseVersion(tag: entry.tag)); at[entry.tag] = index }
            groups[index].entries.append(entry)
            groups[index].isCurrent = groups[index].isCurrent || entry.isCurrent == true
            groups[index].newer = groups[index].newer || entry.newer == true
            if groups[index].notes.isEmpty { groups[index].notes = entry.notes ?? "" }
            if groups[index].date.isEmpty { groups[index].date = entry.date ?? "" }
        }
        return groups
    }
}

/// How far a running installation is, as the installer reports it.
struct UpdateProgress: Sendable {
    var tag: String, message: String
    var percent: Double?, received: Double?, total: Double?, speed: Double?, secondsLeft: Double?
}

/// Releases and the running installation. Kept while the app runs, so the progress is still there after another tab.
@MainActor @Observable final class UpdatesModel {
    static let shared = UpdatesModel()
    private(set) var releases: [ReleaseEntry] = []
    private(set) var current: String?
    private(set) var gitHubProblem: String?
    private(set) var gitLabProblem: String?
    private(set) var tokenSaved = false
    private(set) var autoUpdate = false
    private(set) var autoUpdateAvailable = false
    private(set) var loaded = false
    private(set) var working = false
    private(set) var installing: UpdateProgress?
    private(set) var failed = ""
    private(set) var note = ""
    var busy: Bool { working || installing != nil }

    func load() async {
        guard !working else { return }
        working = true
        do {
            let reply = try await API.host(["type": "updates.list"])
            releases = reply["releases"].array.compactMap { try? $0.decoded(as: ReleaseEntry.self) }
            current = reply["current"].string
            tokenSaved = reply["tokenSaved"].bool == true
            autoUpdate = reply["autoUpdate"].bool == true
            autoUpdateAvailable = reply["autoUpdateAvailable"].bool == true
            gitHubProblem = problem(reply["sources"]["github"], "GitHub")
            gitLabProblem = problem(reply["sources"]["gitlab"], "GitLab")
            note = ""
        } catch { note = error.localizedDescription }
        loaded = true
        working = false
    }
    private func problem(_ state: JSON, _ name: String) -> String? {
        guard state["ok"].bool == false else { return nil }
        let reason = state["error"].string ?? ""
        return name + ": " + (reason.isEmpty ? "not available" : reason)
    }

    func install(_ release: ReleaseEntry) async {
        guard !busy else { return }
        failed = ""; note = ""
        installing = UpdateProgress(tag: release.tag, message: "Preparing the update")
        var request: [String: JSON] = ["type": "updates.install", "tag": .string(release.tag)]
        request["source"] = release.source.map(JSON.string)
        do {
            let reply = try await API.host(.object(request)) { [weak self] step in self?.progress(step, of: release) }
            installing = nil
            await load()
            note = reply["message"].string ?? ""
        } catch {
            installing = nil
            failed = error.localizedDescription
        }
    }
    private func progress(_ step: JSON, of release: ReleaseEntry) {
        guard step["type"].string == "updateProgress", step["tag"].string == release.tag else { return }
        if let source = step["source"].string, !source.isEmpty, let own = release.source, source != own { return }
        installing = UpdateProgress(tag: release.tag, message: step["message"].string ?? "", percent: step["percent"].number, received: step["receivedBytes"].number,
                                           total: step["totalBytes"].number, speed: step["bytesPerSecond"].number, secondsLeft: step["etaSeconds"].number)
    }

    /// The token or the automatic updates; true when it worked.
    @discardableResult func ask(_ request: JSON) async -> Bool {
        working = true
        var worked = false
        do {
            let reply = try await API.host(request)
            if let message = reply["message"].string { note = message }
            worked = true
        } catch { note = error.localizedDescription }
        working = false
        return worked
    }
}
