import SwiftUI

/// Release notes are Markdown from the release job: "## What's new" bullets, then "## Checksums". Only the changes are shown.
private func changes(_ notes: String) -> [String] {
    let text = notes.range(of: "(?m)^##\\s+Checksums", options: .regularExpression).map { String(notes[..<$0.lowerBound]) } ?? notes
    let body = text.replacingOccurrences(of: "(?m)^##\\s+What's new\\s*", with: "", options: .regularExpression)
    return body.split(whereSeparator: \.isNewline).map { $0.replacingOccurrences(of: "^[-*]\\s*", with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
}
private func releaseDay(_ text: String) -> String { Words.date(iso: text)?.formatted(.dateTime.year().month(.abbreviated).day()) ?? "" }
private func sourceName(_ source: String?) -> String { source == "github" ? "GitHub" : source == "gitlab" ? "GitLab" : "" }

/// The installed version, newer and older ones, and how Nexus hears about them.
struct UpdatesSettings: View {
    private let model = UpdatesModel.shared
    private let version = Feeds.version
    @Local private var older: ReleaseEntry?
    @Local private var asking = false
    @Local private var shown: String? // the version chosen on the line

    var body: some View {
        let groups = ReleaseVersion.group(model.releases)
        let latest = groups.first { !$0.installable.isEmpty }
        let next = latest?.newer == true ? latest : nil
        SettingsForm {
            status(next, latest)
            if groups.count > 1 {
                Section("Versions") {
                    VersionLine(groups: groups, shown: shown) { shown = shown == $0 ? nil : $0 }
                    if let group = groups.first(where: { $0.tag == shown }) { versionDetail(group) }
                }
            }
            Section {
                More("All versions", note: groups.isEmpty ? nil : "\(groups.count)") {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(groups) { group in versionRow(group) }
                        if model.loaded && groups.isEmpty { SettingsNote("No releases to show.") }
                    }
                }
                More("GitLab access", note: model.tokenSaved ? "Token saved" : "Needed to see releases on GitLab") { GitLabTokenForm(model: model) }
                More("Instant update news", note: "A GitLab webhook") { WebhookNews() }
            }
        }
        .task { await model.load() }
        .onChange(of: version.value?.latest) { old, new in if old != nil && old != new { Task { await model.load() } } }
        .following(version)
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button("Check now") { Task { await model.load() } }.disabled(model.busy) }
        }
        .confirmationDialog("Go back to \(ReleaseVersion.plain(older?.tag ?? ""))? This turns off automatic updates.", isPresented: $asking, titleVisibility: .visible) {
            Button("Go back", role: .destructive) { if let older { Task { await model.install(older) } } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func status(_ next: ReleaseVersion?, _ latest: ReleaseVersion?) -> some View {
        let title = !model.loaded ? "Checking for updates…" : next.map { "Version \($0.number) is available" } ?? (latest != nil ? "Nexus is up to date" : "No releases found")
        return Section {
            if let progress = model.installing { ProgressLine(progress: progress) }
            if !model.failed.isEmpty { Text(model.failed).foregroundStyle(Color.dangerText).textSelection(.enabled) }
            if let next { ReleaseNotes(notes: next.notes) }
            if let first = next?.preferred {
                Button(model.installing != nil ? "Updating…" : "Update") { install(first) }.buttonStyle(.borderedProminent).disabled(model.busy)
            }
            if model.autoUpdateAvailable {
                SettingsSwitch("Update by itself", hint: "Installs new versions while you are away", value: model.autoUpdate) { on in
                    Task {
                        await model.ask(["type": "updates.autoUpdate", "enabled": .bool(on)])
                        await model.load()
                    }
                }.disabled(model.busy)
            }
            ForEach([model.gitHubProblem, model.gitLabProblem, model.note.isEmpty ? nil : model.note].compactMap { $0 }, id: \.self) { SettingsNote($0) }
        } header: {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if model.loaded {
                    Text(model.current.map { "Installed: " + ReleaseVersion.plain($0) } ?? "Running from a source folder")
                        .font(.callout).foregroundStyle(.secondary).fontWeight(.regular)
                }
            }
        }
    }

    private func versionRow(_ group: ReleaseVersion) -> some View {
        More(group.number, note: group.isCurrent ? releaseDay(group.date) + ", installed" : releaseDay(group.date)) { versionDetail(group) }
    }
    private func versionDetail(_ group: ReleaseVersion) -> some View {
        let choices = group.installable
        return VStack(alignment: .leading, spacing: 8) {
            ReleaseNotes(notes: group.notes)
            if !group.isCurrent {
                HStack {
                    ForEach(choices.indices, id: \.self) { index in
                        let entry = choices[index]
                        Button((group.newer ? "Update" : "Go back") + (choices.count > 1 ? " from " + sourceName(entry.source) : "")) { install(entry) }.disabled(model.busy)
                    }
                    if choices.isEmpty { SettingsNote("This version has no installer.") }
                }
            }
        }
    }

    /// Going back asks first.
    private func install(_ release: ReleaseEntry) {
        if release.newer == true { Task { await model.install(release) } } else { older = release; asking = true }
    }
}

/// Older versions, the installed one and newer ones, oldest at the left. A click shows what a version brought.
private struct VersionLine: View {
    let groups: [ReleaseVersion], shown: String?
    let choose: (String) -> Void
    var body: some View {
        let recent = Array(groups.prefix(6).reversed())
        ViewThatFits(in: .horizontal) {
            line(recent)
            line(Array(recent.suffix(4)))
            line(Array(recent.suffix(2)))
        }
    }
    private func line(_ versions: [ReleaseVersion]) -> some View {
        HStack(spacing: 4) {
            ForEach(Array(versions.enumerated()), id: \.element.id) { index, group in
                if index > 0 { Rectangle().fill(Color.markQuiet).frame(height: 1).frame(minWidth: 12).accessibilityHidden(true) }
                let word = group.isCurrent ? "Installed" : group.newer ? "Available" : "Older"
                Button { choose(group.tag) } label: {
                    VStack(spacing: 2) {
                        Image(systemName: group.isCurrent ? "checkmark.circle.fill" : group.newer ? "arrow.down.circle" : "circle")
                            .foregroundStyle(group.newer ? Color.accentColor : group.isCurrent ? Color.primary : Color.secondary)
                        Text(group.number).monospacedDigit()
                        Text(word).font(.caption).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 8).padding(.vertical, 4).fixedSize().contentShape(.rect)
                    .background(Color.accentColor.opacity(shown == group.tag ? 0.14 : 0), in: .rect(cornerRadius: 6))
                }
                .buttonStyle(.plain).accessibilityElement(children: .ignore).accessibilityLabel("Version \(group.number), \(word)")
                .accessibilityAddTraits(shown == group.tag ? [.isButton, .isSelected] : .isButton)
            }
        }
    }
}

private struct ProgressLine: View {
    let progress: UpdateProgress
    var body: some View {
        let facts = [progress.received.map { Words.size($0) + (progress.total.map { $0 > 0 ? " of " + Words.size($0) : "" } ?? "") },
                     progress.speed.flatMap { $0 > 0 ? Words.size($0) + "/s" : nil },
                     progress.secondsLeft.flatMap { $0 > 0 ? $0 < 60 ? "\(Int($0)) s left" : "\(Int(($0 / 60).rounded(.up))) min left" : nil }]
            .compactMap { $0 }.joined(separator: " · ")
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(progress.message)
                Spacer()
                Text(facts).font(.callout).foregroundStyle(.secondary).monospacedDigit()
            }
            if let percent = progress.percent {
                ProgressView(value: max(0, min(100, percent)), total: 100).accessibilityLabel("Update progress")
            } else {
                ProgressView().progressViewStyle(.linear).accessibilityLabel("Update progress")
            }
        }
    }
}

private struct ReleaseNotes: View {
    let notes: String
    var body: some View {
        let list = changes(notes)
        if list.isEmpty { SettingsNote("No release notes.") } else {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(list.indices, id: \.self) { index in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("•").accessibilityHidden(true)
                        Text(list[index]).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }.font(.callout)
                }
            }
        }
    }
}

private struct GitLabTokenForm: View {
    let model: UpdatesModel
    @Local private var token = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SettingsNote("The GitLab project is private. Save an access token with the read_api scope.")
            HStack {
                SecureField("GitLab access token", text: $token).labelsHidden().textFieldStyle(.roundedBorder).onSubmit { save() }
                Button("Save token") { save() }.disabled(model.busy || blank)
            }
        }
    }
    private var blank: Bool { token.trimmingCharacters(in: .whitespaces).isEmpty }
    private func save() {
        guard !blank, !model.busy else { return }
        Task {
            if await model.ask(["type": "updates.saveToken", "token": .string(token)]) {
                token = ""
                await model.load()
            }
        }
    }
}
