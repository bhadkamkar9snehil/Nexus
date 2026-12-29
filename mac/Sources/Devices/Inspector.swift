// One device: what can be done with it, what it shares, and what it may do here. Native form of monitor-ui/inspector.tsx.
import SwiftUI

private let symbols = ["screen": "display", "terminal": "apple.terminal", "file": "paperplane", "files": "folder", "command": "chevron.right.square", "clipboard": "doc.on.clipboard", "test": "waveform.path.ecg",
                       "details": "macwindow", "settings": "slider.horizontal.3", "lock": "lock", "sleep": "moon", "restart": "arrow.clockwise", "shutdown": "power", "wake": "power"]
private let labels = ["terminal": "Terminal", "file": "Send file", "files": "Browse files", "command": "Run a command", "clipboard": "Send clipboard", "test": "Test link", "details": "Shared apps",
                      "settings": "Tailscale settings", "lock": "Lock", "sleep": "Sleep", "restart": "Restart", "shutdown": "Shut down", "wake": "Wake"]
private let finished = ["screen": "Opening", "terminal": "Opening", "clipboard": "Clipboard sent", "settings": "Opening", "lock": "Locked", "sleep": "Going to sleep", "restart": "Restarting", "shutdown": "Shutting down", "wake": "Wake signal sent"]
private let order = ["screen", "terminal", "files", "file", "clipboard", "command", "details", "test", "settings", "wake"], power = ["lock", "sleep", "restart", "shutdown"]

struct DeviceInspector: View {
    let node: Node, runs: [Run], now: Milliseconds
    let close: () -> Void
    @Environment(Router.self) private var router
    @Local private var work = DeviceWork()
    @Local private var panel = ""
    @Local private var choosing = false
    @Local private var dropping = false

    private func label(_ action: String) -> String { action == "screen" ? (node.os == "macOS" ? "Screen Sharing" : "Remote Desktop") : labels[action] ?? action }

    var body: some View {
        let offered = order.filter { node.device?.actions?.contains($0) == true }, canPower = power.filter { node.device?.actions?.contains($0) == true }
        let mine = runs.filter { node.is($0.computer) }
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: node.symbol).font(.title2).foregroundStyle(.secondary).frame(width: 28).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(node.id).font(.headline).lineLimit(2).textSelection(.enabled).accessibilityAddTraits(.isHeader)
                        HStack(spacing: 8) { Text(node.system).foregroundStyle(.secondary); DeviceState(node: node, text: node.state) }.font(.callout)
                    }
                    Spacer(minLength: 0)
                    HomeClose(close: close)
                }
                actions(offered, canPower)
                switch panel {
                case "files": DeviceFiles(node: node, work: work)
                case "command": DeviceCommand(node: node)
                case "details": DeviceApps(node: node)
                default: EmptyView()
                }
                calls(mine)
                facts
                if let peer = node.peer { DeviceAllowed(peer: peer, work: work) }
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }
        .overlay { if dropping { RoundedRectangle(cornerRadius: 8).stroke(Color.accentColor, lineWidth: 2).padding(4) } }
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            guard node.device?.takesFiles == true, !files.isEmpty else { return false }
            work.send(files, to: node.id)
            return true
        } isTargeted: { dropping = $0 && node.device?.takesFiles == true }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.item], allowsMultipleSelection: true) { if case .success(let files) = $0 { work.send(files, to: node.id) } }
        .accessibilityElement(children: .contain).accessibilityLabel(node.id)
    }

    @ViewBuilder private func actions(_ offered: [String], _ canPower: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let first = offered.first {
                Button { go(first) } label: { Text(label(first)).frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent).controlSize(.large).disabled(!work.busy.isEmpty)
            }
            ChipFlow(spacing: 6) {
                ForEach(offered.dropFirst(), id: \.self) { action in tool(label(action), symbols[action] ?? "circle", on: panel == action) { go(action) }.disabled(!work.busy.isEmpty) }
                if let peer = node.peer { tool("Messages", "bubble.left.and.bubble.right", on: false) { router.open(.messages, "", peer.name) } }
                if !canPower.isEmpty { tool("Power", "power", on: panel == "power") { panel = panel == "power" ? "" : "power" } }
            }
            if panel == "power" {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible())], spacing: 6) {
                    ForEach(canPower, id: \.self) { action in
                        Button { go(action) } label: { Label(label(action), systemImage: symbols[action] ?? "power").frame(maxWidth: .infinity) }.disabled(!work.busy.isEmpty)
                    }
                }
            }
            if !work.busy.isEmpty, work.note.isEmpty { Text("Working…").font(.callout).foregroundStyle(.secondary) } else { WorkNote(work: work) }
        }
    }
    private func tool(_ title: String, _ symbol: String, on: Bool, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { Image(systemName: symbol).frame(width: 20, height: 20) }.help(title).accessibilityLabel(title)
            .tint(on ? Color.accentColor : nil).accessibilityAddTraits(on ? .isSelected : [])
    }
    private func go(_ action: String) {
        if action == "file" { choosing = true; return }
        if ["files", "command", "details"].contains(action) { panel = panel == action ? "" : action; return }
        work.run(action) {
            guard let answer = try await DeviceWork.device(node.id, action) else { return nil }
            if action == "test" { return linkResult(answer) }
            return finished[action]
        }
    }

    @ViewBuilder private func calls(_ mine: [Run]) -> some View {
        let trace = CallTrace60(mine, now: now)
        HStack(spacing: 10) {
            Button(trace.count > 0 ? Words.many(trace.count, "call") : "No calls") { router.open(.calls, "calls", node.peer?.name ?? node.id) }.buttonStyle(.link)
            TraceBars(trace: trace).frame(height: 22)
            Text("1 h").foregroundStyle(.secondary)
        }.font(.callout)
        let latest = latest(mine)
        if !latest.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("Lately").font(.headline).accessibilityAddTraits(.isHeader)
                ForEach(latest) { run in
                    Button { router.open(.calls, "calls", run.id) } label: {
                        HStack { Text(Words.tool(run.tool)).lineLimit(1); Spacer(minLength: 8); Text(Words.moment(run.started, now: Words.date(now))).foregroundStyle(.secondary).monospacedDigit() }.contentShape(.rect)
                    }.buttonStyle(.plain).font(.callout).padding(.vertical, 2)
                }
            }
        }
    }
    /// The newest call of each tool.
    private func latest(_ runs: [Run]) -> [Run] {
        var seen = Set<String>()
        return Array(runs.sorted { $0.started > $1.started }.filter { !$0.tool.hasPrefix("peer_") && seen.insert($0.tool).inserted }.prefix(4))
    }
    private var facts: some View {
        let d = node.device
        let elses = node.peer.map { $0.own != true } ?? (d?.mine != true && (d?.tags ?? []).isEmpty)
        func amount(_ bytes: Double?) -> String? { bytes.flatMap { $0 > 0 ? Int64($0).formatted(.byteCount(style: .file)) : nil } }
        return Facts([("Address", d?.address), ("Path", node.online ? node.pathName : nil), ("Received", amount(d?.received)), ("Sent", amount(d?.sent)),
                      ("Networks", d?.networks?.joined(separator: ", ")), ("Sign-in left", d?.signIn), ("Owner", elses ? "Someone else" : nil)])
    }
}
/// What a link test found.
func linkResult(_ answer: JSON) -> String {
    guard answer["answered"].bool == true else { return "No answer" }
    return [answer["path"].string.map(Node.path), answer["delay_ms"].number.map { Words.number($0) + " ms" }].compactMap { $0 }.joined(separator: ", ")
}

/// A dot and how the device is reached, or when it was last seen.
struct DeviceState: View {
    let node: Node, text: String
    var body: some View {
        HStack(spacing: 5) { Circle().fill(node.online ? Color.green : Color.secondary.opacity(0.45)).frame(width: 7, height: 7).accessibilityHidden(true); Text(text).foregroundStyle(.secondary).lineLimit(1) }
    }
}

/// The folders of the other computer; a file there is copied to Downloads here.
private struct DeviceFiles: View {
    let node: Node, work: DeviceWork
    @Local private var path = ""
    @Local private var typed = ""
    @Local private var entries: [JSON]?
    private var windows: Bool { node.os == "windows" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Button("Up", systemImage: "arrow.up") { show(up) }.labelStyle(.iconOnly).help("Up").disabled(entries == nil || !work.busy.isEmpty)
                TextField("Folder", text: $typed).textFieldStyle(.roundedBorder).labelsHidden().onSubmit { show(typed) }
            }
            if let entries {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                            let name = entry["name"].string ?? "", folder = isFolder(entry)
                            Button { folder ? show(join(name)) : copy(name) } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: folder ? "folder" : "doc").foregroundStyle(.secondary).frame(width: 16)
                                    Text(name).lineLimit(1).truncationMode(.middle)
                                    Spacer(minLength: 4)
                                    if !folder { Image(systemName: "arrow.down.circle").foregroundStyle(.secondary) }
                                }.padding(.vertical, 3).contentShape(.rect)
                            }.buttonStyle(.plain).help(folder ? "Open" : "Copy to Downloads").disabled(!work.busy.isEmpty)
                        }
                        if entries.isEmpty { Text("Empty folder").foregroundStyle(.secondary) }
                    }
                }.frame(maxHeight: 260)
            }
        }.font(.callout).task { show("") }
    }
    private func isFolder(_ entry: JSON) -> Bool { (entry["type"].string ?? entry["kind"].string ?? "").contains(/dir|folder/) }
    private var bare: String { path.replacing(/[\\\/]+$/, with: "") }
    private func join(_ name: String) -> String { bare + (windows ? "\\" : "/") + name }
    private var up: String {
        let above = bare.replacing(/[\\\/][^\\\/]*$/, with: "")
        return above.isEmpty ? (windows ? "\\" : "/") : above.wholeMatch(of: /[A-Za-z]:/) != nil ? above + "\\" : above
    }
    private func show(_ wanted: String) {
        work.run("files") {
            var to = wanted
            if to.isEmpty { to = try await DeviceWork.device(node.id, "details")?["home"].string ?? "" }
            if to.isEmpty { throw NexusError("The home folder is not known. Type a folder.") }
            guard let answer = try await DeviceWork.device(node.id, "files", ["path": .string(to)]) else { return nil }
            path = answer["path"].string ?? to; typed = path
            entries = answer["entries"].array.sorted { a, b in isFolder(a) != isFolder(b) ? isFolder(a) : (a["name"].string ?? "").localizedStandardCompare(b["name"].string ?? "") == .orderedAscending }
            return nil
        }
    }
    private func copy(_ name: String) {
        work.run("files") { try await DeviceWork.device(node.id, "get_file", ["path": .string(join(name))]) == nil ? nil : "Saved in Downloads" }
    }
}

private struct DeviceCommand: View {
    let node: Node
    @Local private var text = ""
    @Local private var output = ""
    @Local private var busy = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField(node.os == "windows" ? "PowerShell" : "zsh", text: $text, axis: .vertical).lineLimit(2...6).font(.callout.monospaced()).textFieldStyle(.roundedBorder).autocorrectionDisabled().accessibilityLabel("Command")
            Button(busy ? "Running…" : "Run") { run() }.keyboardShortcut(.return, modifiers: .command).disabled(busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if !output.isEmpty { ScrollView { Text(output).font(.caption.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(8) }.frame(maxHeight: 220).background(Color.group, in: .rect(cornerRadius: 6)) }
        }
    }
    private func run() {
        busy = true; output = ""
        Task {
            do {
                let answer = try await DeviceWork.device(node.id, "command", ["text": .string(text)]) ?? .null
                let said = (answer["output"].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines), code = answer["exit_code"].int ?? 0
                output = answer.isNull ? "" : !said.isEmpty ? said : code != 0 ? "Exit code \(code)" : "Done"
            } catch { output = error.localizedDescription }
            busy = false
        }
    }
}

private struct DeviceApps: View {
    let node: Node
    @Local private var apps: [SharedApp]?
    @Local private var problem = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Shared apps").font(.headline).accessibilityAddTraits(.isHeader)
            if !problem.isEmpty { ProblemText(problem) }
            else if let apps {
                let open = apps.filter { $0.url != nil }
                ForEach(open) { app in Button { DeviceWork.open(app.url) } label: { Label(app.path == "/" ? app.plainTarget : app.path ?? app.plainTarget, systemImage: "arrow.up.forward.square") }.buttonStyle(.link).help(app.url ?? "") }
                if open.isEmpty { Text("Nothing shared").foregroundStyle(.secondary) }
            } else { Text("Reading…").foregroundStyle(.secondary) }
        }.font(.callout).task {
            do { apps = try await DeviceWork.device(node.id, "details")?["shared"].decoded() ?? [] } catch { problem = error.localizedDescription }
        }
    }
}

/// What the other computer may do here.
private struct DeviceAllowed: View {
    let peer: Peer, work: DeviceWork
    var body: some View {
        More("Allowed", open: true) {
            VStack(alignment: .leading, spacing: 8) {
                row("Connected", peer.enabled) { PeerRules.set(peer, ["enabled": .bool($0)], work) }
                row("Messages", peer.allow?.chat == true || peer.allow?.mail == true) { PeerRules.messages(peer, $0, work) }
                if peer.own == true { row("Tools of this computer", peer.allow?.tools != false) { PeerRules.tools(peer, $0, work) } }
                Button("Remove pairing", role: .destructive) { PeerRules.remove(peer, work) }.buttonStyle(.borderless)
            }.disabled(!work.busy.isEmpty)
        }
    }
    private func row(_ title: String, _ value: Bool, _ change: @escaping @MainActor (Bool) -> Void) -> some View {
        HStack { Text(title); Spacer(); Toggle(title, isOn: Binding(get: { value }, set: change)).labelsHidden().toggleStyle(.switch).controlSize(.small) }
    }
}
/// The changes to what a paired computer may do here.
@MainActor enum PeerRules {
    static func set(_ peer: Peer, _ change: [String: JSON], _ work: DeviceWork) {
        work.change { try await API.post("/api/peers/set", .object(change.merging(["name": .string(peer.name)]) { $1 })) }
    }
    static func messages(_ peer: Peer, _ on: Bool, _ work: DeviceWork) { set(peer, ["allow": ["chat": .bool(on), "mail": .bool(on)]], work) }
    static func tools(_ peer: Peer, _ on: Bool, _ work: DeviceWork) {
        work.change {
            if on, !(await DeviceWork.agreed("Let \(peer.name) control this computer? Agents there can run commands and use files and apps here with your account.")) { return nil }
            return try await API.post("/api/peers/set", ["name": .string(peer.name), "allow": ["tools": .bool(on)]])
        }
    }
    static func remove(_ peer: Peer, _ work: DeviceWork) {
        work.change {
            guard await DeviceWork.agreed("Remove \(peer.name)? It can be paired again later.") else { return nil }
            return try await API.post("/api/peers/remove", ["name": .string(peer.name)])
        }
    }
}
