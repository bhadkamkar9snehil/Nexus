// Devices: all of them with their connection, what is shared, the way to the internet, and who may do what.
// Native form of monitor-ui/devices.tsx.
import AppKit
import SwiftUI

struct DevicesPages: View {
    let tab: String
    private let net = Feeds.tailnet, peers = Feeds.peers
    @Local private var work = DeviceWork()

    var body: some View {
        content.following(net).following(peers)
    }
    @ViewBuilder private var content: some View {
        if tab == "all" {
            if peers.value == nil, peers.error == nil { HomePlaceholder() } else { AllDevices(work: work) }
        } else if let value = net.value {
            ScrollPage {
                WorkNote(work: work)
                switch tab {
                case "sharing": SharingView(net: value, work: work)
                case "network": NetworkView(net: value, work: work)
                default: AccessView(work: work)
                }
            }
        } else if let error = net.error { Empty(error, symbol: "exclamationmark.triangle").frame(maxHeight: .infinity) }
        else { HomePlaceholder() }
    }
}

struct CopyButton: View {
    let text: String
    @Local private var copied = false
    var body: some View {
        Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
            NSPasteboard.general.clearContents()
            copied = NSPasteboard.general.setString(text, forType: .string)
        }.labelStyle(.iconOnly).buttonStyle(.borderless).help(copied ? "Copied" : "Copy")
    }
}

private struct AllDevices: View {
    let work: DeviceWork
    private let runs = Feeds.runs, net = Feeds.tailnet, peers = Feeds.peers
    @Local private var selected: String?
    @Local private var pairing = false

    var body: some View {
        let nodes = Node.all(net.value, peers.value), node = nodes.first { $0.id == selected }, now = HomeFormat.nowMs()
        return ListDetail(detailWidth: 320, showsDetail: node != nil) {
            VStack(alignment: .leading, spacing: 0) {
                let failed = [net.error, peers.error == net.error ? nil : peers.error].compactMap { $0 }, news = failed + (net.value?.warnings ?? [])
                if !work.note.isEmpty || !news.isEmpty {
                    VStack(alignment: .leading, spacing: 4) { WorkNote(work: work); ForEach(news, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Color.warningText) } }.padding(12)
                    Divider()
                }
                Table(nodes, selection: $selected) {
                    TableColumn("Computer") { item in
                        HStack(spacing: 8) {
                            Image(systemName: item.symbol).foregroundStyle(.secondary).frame(width: 18)
                            Text(item.id).fontWeight(.medium).lineLimit(1)
                            Text(item.system).foregroundStyle(.secondary).lineLimit(1)
                        }.help(item.id)
                    }.width(min: 180, ideal: 260)
                    TableColumn("Connection") { DeviceState(node: $0, text: $0.online ? $0.pathName : $0.state) }.width(min: 100, ideal: 130)
                    TableColumn("Calls, last hour") { item in
                        let trace = CallTrace60((runs.value ?? []).filter { item.is($0.computer) }, now: now)
                        if item.online, trace.count > 0 { HStack(spacing: 8) { Text("\(trace.count)").monospacedDigit().frame(width: 28, alignment: .trailing); TraceBars(trace: trace).frame(height: 18) } }
                    }.width(min: 110, ideal: 170)
                    TableColumn("Received") { Text(amount($0.device?.received)).monospacedDigit().foregroundStyle(.secondary) }.width(min: 60, ideal: 80)
                    TableColumn("Sent") { Text(amount($0.device?.sent)).monospacedDigit().foregroundStyle(.secondary) }.width(min: 60, ideal: 80)
                    TableColumn("Sign-in left") { item in Text(item.device?.signIn ?? "").monospacedDigit().foregroundStyle((item.device?.daysLeft ?? 99) < 14 ? Color.warningText : Color.secondary) }.width(min: 70, ideal: 90)
                }
                .overlay { if nodes.isEmpty, net.error == nil, peers.error == nil { Empty("No other computer yet", symbol: "desktopcomputer") } }
                .alternatingRowBackgrounds(.disabled)
                .accessibilityLabel("Devices")
            }
        } detail: { if let node { DeviceInspector(node: node, runs: runs.value ?? [], now: now) { selected = nil }.id(node.id) } }
        .following(runs)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button("Look for devices", systemImage: "arrow.clockwise") { work.change { try await API.post("/api/peers/refresh") } }.help("Look for devices").disabled(!work.busy.isEmpty)
                Button("Pair a computer", systemImage: "plus") { pairing = true }.help("Pair a computer").popover(isPresented: $pairing, arrowEdge: .bottom) { PairForm { pairing = false } }
            }
        }
    }
    private func amount(_ bytes: Double?) -> String { bytes.map { $0 > 0 ? Int64($0).formatted(.byteCount(style: .file)) : "" } ?? "" }
}

/// Make a code on one computer and enter it on the other.
private struct PairForm: View {
    let close: () -> Void
    @Local private var work = DeviceWork()
    @Local private var code: (text: String, minutes: Int?)?
    @Local private var entered = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Pair a computer").font(.headline).accessibilityAddTraits(.isHeader)
            if let code {
                HStack { Text(code.text).font(.body.monospaced()).textSelection(.enabled).lineLimit(3).accessibilityLabel("Pairing code " + code.text); CopyButton(text: code.text) }
                if let minutes = code.minutes { Text("Valid for \(minutes) min").font(.callout).foregroundStyle(.secondary) }
            } else {
                Button("Make a code") {
                    work.run { let answer = try await API.post("/api/peers/code"); code = answer["code"].string.map { ($0, answer["expiresInMinutes"].int) }; return nil }
                }.disabled(!work.busy.isEmpty)
            }
            Divider()
            HStack {
                TextField("Code from the other computer", text: $entered).textFieldStyle(.roundedBorder).onSubmit(pair)
                Button("Pair", action: pair).keyboardShortcut(.defaultAction).disabled(!work.busy.isEmpty || entered.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            WorkNote(work: work)
        }.padding(16).frame(width: 380)
    }
    private func pair() { work.change { let answer = try await API.post("/api/peers/pair", ["code": .string(entered)]); close(); return answer } }
}

// MARK: Sharing

private struct SharingView: View {
    let net: Tailnet, work: DeviceWork
    @Local private var target = ""
    @Local private var path = ""
    @Local private var over = ""
    @Local private var folders: JSON?
    @Local private var name = ""
    @Local private var folder = ""

    var body: some View {
        let busy = !work.busy.isEmpty, blank = target.trimmingCharacters(in: .whitespaces).isEmpty
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 14) { lanes(busy, blank) }.frame(minWidth: 820)
            VStack(alignment: .leading, spacing: 14) { lanes(busy, blank) }
        }
        Panel("Folders") {
            if let note = folders?["note"].string { LinkedNote(text: note) }
            else if let folders {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(folders["folders"].array, id: \.self) { item in
                        HStack { Image(systemName: "folder").foregroundStyle(.secondary); Text(item["name"].string ?? "").fontWeight(.medium); Text(item["path"].string ?? "").foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle); Spacer()
                            Button("Stop") { work.run { if let answer = try await DeviceWork.tailscale("unshare_folder", ["name": item["name"]]) { self.folders = answer }; return nil } }.buttonStyle(.borderless).disabled(busy) }
                    }
                    HStack {
                        TextField("Name", text: $name).frame(maxWidth: 160)
                        TextField("Full path of the folder", text: $folder)
                        Button("Share") { work.run { if let answer = try await DeviceWork.tailscale("share_folder", ["name": .string(name), "path": .string(folder)]) { self.folders = answer; name = ""; folder = "" }; return nil } }
                            .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || folder.trimmingCharacters(in: .whitespaces).isEmpty)
                    }.textFieldStyle(.roundedBorder)
                }
            }
        } accessory: { if folders == nil { Button("Show") { work.run { folders = try await DeviceWork.tailscale("folders"); return nil } }.disabled(busy) } }
    }
    @ViewBuilder private func lanes(_ busy: Bool, _ blank: Bool) -> some View {
        Lane(title: "Only this computer", symbol: "laptopcomputer") {
            TextField("Port, page or folder", text: $target, prompt: Text("3000")).accessibilityLabel("Port, page or folder")
            TextField("Address ending", text: $path, prompt: Text("/")).accessibilityLabel("Address ending")
            Button("Share with my devices") { begin("devices") }.buttonStyle(.borderedProminent).disabled(busy || blank)
            Button("Share publicly") { begin("internet") }.disabled(busy || blank)
        }.textFieldStyle(.roundedBorder)
        lane("devices", "My devices", "macbook.and.iphone", busy)
        lane("internet", "Anyone on the internet", "globe", busy)
    }
    private func lane(_ reach: String, _ title: String, _ symbol: String, _ busy: Bool) -> some View {
        let apps = (net.shared ?? []).filter { $0.reach == reach }
        return Lane(title: title, symbol: symbol, over: over == reach) {
            ForEach(apps) { app in
                VStack(alignment: .leading, spacing: 4) {
                    Text(app.name).fontWeight(.semibold).lineLimit(1)
                    Text(app.plainTarget).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    if let url = app.url { Text(url.replacing("https://", with: "")).font(.callout).lineLimit(2).textSelection(.enabled) }
                    HStack { if let url = app.url { Button("Open") { DeviceWork.open(url) }; CopyButton(text: url) }; Spacer(); Button("Stop") { work.change { try await stop(app) } }.buttonStyle(.borderless).disabled(busy) }
                }.padding(10).frame(maxWidth: .infinity, alignment: .leading).background(Color(nsColor: .controlBackgroundColor), in: .rect(cornerRadius: 8))
                    .draggable(app.id)
            }
            if apps.isEmpty { Text("Nothing shared").foregroundStyle(.secondary) }
        }
        .dropDestination(for: String.self) { ids, _ in
            guard let app = (net.shared ?? []).first(where: { ids.contains($0.id) }), app.reach != reach, app.path != nil else { return false }
            // Dropping an app on another lane shares it there and stops it here.
            work.change { guard let answer = try await share(app.target, app.path ?? "/", reach) else { return nil }; _ = try await stop(app); return answer }
            return true
        } isTargeted: { over = $0 ? reach : over == reach ? "" : over }
    }
    private func begin(_ reach: String) { work.change { let answer = try await share(target, path, reach); if answer != nil { target = ""; path = "" }; return answer } }
    private func share(_ to: String, _ at: String, _ reach: String) async throws -> JSON? {
        try await DeviceWork.tailscale("share", ["target": .string(to.trimmingCharacters(in: .whitespaces)), "path": .string("/" + at.trimmingCharacters(in: .whitespaces).drop { $0 == "/" }), "reach": .string(reach)])
    }
    private func stop(_ app: SharedApp) async throws -> JSON? {
        try await DeviceWork.tailscale("unshare", ["port": .init(app.port)].merging(app.path.map { ["path": .string($0)] } ?? [:]) { $1 })
    }
}
private struct Lane<Content: View>: View {
    let title: String, symbol: String
    var over = false
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { Label(title, systemImage: symbol).font(.headline).accessibilityAddTraits(.isHeader); content; Spacer(minLength: 0) }
            .padding(14).frame(maxWidth: .infinity, minHeight: 220, alignment: .topLeading).background(Color.group, in: .rect(cornerRadius: 12))
            .overlay { if over { RoundedRectangle(cornerRadius: 12).stroke(Color.accentColor, lineWidth: 2) } }
    }
}
/// A reason from Tailscale; the page it names opens in the browser.
private struct LinkedNote: View {
    let text: String
    var body: some View {
        let link = text.firstMatch(of: /https:\/\/\S+/).map { String($0.0) }
        VStack(alignment: .leading, spacing: 6) {
            Text((link.map { text.replacing($0, with: "") } ?? text).replacing(/\s+(at|Open)\s*$/, with: ".")).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if let link { Button("Open the page") { DeviceWork.open(link) }.buttonStyle(.link) }
        }
    }
}

// MARK: Network

private let switches = [("use_names", "Use computer names"), ("use_networks", "Reach networks of other devices"), ("offer_exit", "Offer this internet connection"), ("keep_local_network", "Keep the local network while using another connection"),
                        ("block_incoming", "Block incoming connections"), ("auto_update", "Update Tailscale automatically"), ("ssh", "Accept SSH from my devices"), ("web_settings", "Settings page for my devices"),
                        ("app_connector", "Route apps for my devices"), ("report_posture", "Report system details for access rules")]

private struct NetworkView: View {
    let net: Tailnet, work: DeviceWork
    @Local private var line: JSON?
    @Local private var networks: String?
    @Local private var accounts: [JSON]?
    @Local private var facts: [(String, String?)] = []
    @Local private var tests: [String: String] = [:]

    var body: some View {
        let busy = !work.busy.isEmpty, devices = net.devices ?? [], through = devices.first { $0.isExit == true }
        route(through)
        ChipFlow(spacing: 6) {
            exit("Local network", on: through == nil, off: busy) { if through != nil { work.change { try await DeviceWork.tailscale("exit") } } }
            ForEach(devices.filter { $0.offersExit == true }, id: \.name) { device in
                exit(device.name, on: device.isExit == true, off: busy || !device.online) { if device.isExit != true { work.change { try await DeviceWork.tailscale("exit", ["name": .string(device.name)]) } } }
            }
        }.accessibilityElement(children: .contain).accessibilityLabel("Send internet traffic through")
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 20) { VStack(spacing: 20) { connections(busy); reach(devices) }; own(busy) }.frame(minWidth: 780)
            VStack(spacing: 20) { connections(busy); reach(devices); own(busy) }
        }
        Panel("Tailscale " + (net.own.version ?? ""), note: net.own.network) {
            if let accounts {
                VStack(alignment: .leading, spacing: 10) {
                    ChipFlow(spacing: 6) {
                        ForEach(accounts, id: \.self) { account in
                            exit(account["account"].string ?? "", on: account["active"].bool == true, off: busy) {
                                if account["active"].bool != true { work.change { let answer = try await DeviceWork.tailscale("switch_account", ["name": account["id"]]); if let answer { self.accounts = answer["accounts"].array }; return answer } }
                            }
                        }
                    }
                    Facts(facts)
                }
            } else { Button("Accounts and lock") { more() }.disabled(busy) }
        } accessory: { if let newer = net.own.newer { Button("Update to " + newer) { work.change("Tailscale is updated") { try await DeviceWork.tailscale("update") } }.disabled(busy) } }
    }
    private func more() {
        work.run {
            let found = try await DeviceWork.tailscale("accounts")
            let lock = try? await DeviceWork.tailscale("lock"), services = try? await DeviceWork.tailscale("services")
            let waiting = lock?["waiting"].array.compactMap(\.string) ?? []
            facts = [("Network lock", lock == nil ? "Not known" : lock?["on"].bool != true ? "Off" : waiting.isEmpty ? "On" : "On, waiting: " + waiting.joined(separator: ", ")),
                     ("Services", services?["text"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "None")]
            accounts = found?["accounts"].array ?? []
            return nil
        }
    }
    private func exit(_ title: String, on: Bool, off: Bool, _ choose: @escaping () -> Void) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { _ in choose() })) { Text(title).lineLimit(1) }.toggleStyle(.button).disabled(off)
    }
    private func route(_ through: TailDevice?) -> some View {
        let me = Node(id: net.own.name, device: net.own, peer: nil, online: true, os: net.own.os)
        let middle = through.map { Node(id: $0.name, device: $0, peer: nil, online: true, os: $0.os) }
        return HStack(spacing: 12) {
            stop(me.id, me.symbol); cable; stop(middle?.id ?? "Local network", middle?.symbol ?? "wifi.router"); cable; stop("Internet", "globe")
        }
        .padding(.horizontal, 28).padding(.vertical, 20).background(Bench.mat, in: .rect(cornerRadius: 12)).foregroundStyle(.white)
        .accessibilityElement(children: .combine).accessibilityLabel("Way to the internet")
    }
    private func stop(_ name: String, _ symbol: String) -> some View { VStack(spacing: 6) { Image(systemName: symbol).font(.title2); Text(name).font(.callout.weight(.semibold)).lineLimit(1) }.layoutPriority(1) }
    private var cable: some View { Capsule().fill(Bench.wire).frame(height: 3).frame(maxWidth: .infinity) }

    private func connections(_ busy: Bool) -> some View {
        Panel("Connections") {
            VStack(alignment: .leading, spacing: 8) {
                if let line { Text((line["note"].string ?? "Direct connections are possible.") + (line["nearest_relay_ms"].number.map { " Nearest relay \(Words.number($0)) ms." } ?? "")).fixedSize(horizontal: false, vertical: true) }
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 7) {
                    GridRow { Text("Computer"); Text("Path"); Text("Received").gridColumnAlignment(.trailing); Text("Sent").gridColumnAlignment(.trailing) }.font(.callout).foregroundStyle(.secondary)
                    ForEach(Node.current().filter { $0.online && $0.device != nil }) { node in
                        Divider()
                        GridRow {
                            Button(node.id) { test(node.id) }.buttonStyle(.link).lineLimit(1).help("Test link")
                            Text(tests[node.id] ?? node.pathName).lineLimit(1)
                            Text(Int64(node.device?.received ?? 0).formatted(.byteCount(style: .file))).monospacedDigit()
                            Text(Int64(node.device?.sent ?? 0).formatted(.byteCount(style: .file))).monospacedDigit()
                        }.font(.callout)
                    }
                }
            }
        } accessory: { Button("Test this network") { work.run { line = try await DeviceWork.tailscale("connection"); return nil } }.disabled(busy) }
    }
    private func test(_ name: String) {
        tests[name] = "Testing…"
        Task { do { tests[name] = linkResult(try await DeviceWork.device(name, "test") ?? .null) } catch { tests[name] = error.localizedDescription } }
    }
    private func reach(_ devices: [TailDevice]) -> some View {
        let offered = devices.flatMap { device in (device.networks ?? []).map { (device.name, $0) } }
        return Panel("Networks you can reach") {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(offered, id: \.1) { name, network in HStack { Text(network).monospacedDigit(); Spacer(); Text(name).foregroundStyle(.secondary) } }
                if offered.isEmpty { Text("None offered").foregroundStyle(.secondary) }
            }
        }
    }
    private func own(_ busy: Bool) -> some View {
        Panel("This computer") {
            if let settings = net.settings, !settings.isNull {
                let saved = settings["networks"].array.compactMap(\.string).joined(separator: ", ")
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(switches.filter { !settings[$0.0].isNull }, id: \.0) { key, text in SwitchRow(text, settings[key].bool == true) { on in work.change { try await DeviceWork.set([key: .bool(on)]) } } }
                    SwitchRow("Relay for my other devices", settings["relay_port"].string != nil || settings["relay_port"].number != nil) { on in work.change { try await DeviceWork.set(["relay": .bool(on)]) } }
                    Text("Networks this computer offers").padding(.top, 4)
                    HStack {
                        TextField("Networks this computer offers", text: Binding(get: { networks ?? saved }, set: { networks = $0 }), prompt: Text("192.168.1.0/24")).labelsHidden().textFieldStyle(.roundedBorder)
                        Button("Save") { let list = (networks ?? "").split(whereSeparator: { $0 == "," || $0.isWhitespace }).map(String.init); networks = nil; work.change { try await DeviceWork.set(["networks": .init(list)]) } }.disabled(networks == nil || networks == saved)
                    }
                }.disabled(busy)
            } else { Text("The settings of Tailscale could not be read.").foregroundStyle(.secondary) }
        }
    }
}
struct SwitchRow: View {
    let title: String, value: Bool, change: @MainActor (Bool) -> Void
    init(_ title: String, _ value: Bool, _ change: @escaping @MainActor (Bool) -> Void) { self.title = title; self.value = value; self.change = change }
    var body: some View { HStack { Text(title).fixedSize(horizontal: false, vertical: true); Spacer(minLength: 8); Toggle(title, isOn: Binding(get: { value }, set: change)).labelsHidden().toggleStyle(.switch).controlSize(.small) } }
}

// MARK: Access

struct AdminOverview: Decodable, Sendable {
    struct Device: Decodable, Hashable, Sendable, Identifiable {
        struct Offer: Decodable, Hashable, Sendable { var network: String, allowed: Bool }
        var id: String, name: String, user: String?, waiting: Bool?, neverExpires: Bool?, oldVersion: Bool?, networks: [Offer]?
        private enum CodingKeys: String, CodingKey { case id, name, user, waiting, networks, neverExpires = "never_expires", oldVersion = "old_version" }
    }
    var keySaved: Bool?, devices: [Device]?, settings: JSON?
    private enum CodingKeys: String, CodingKey { case devices, settings, keySaved = "key_saved" }
}
extension Feeds {
    /// Tailscale's own service is asked rarely: a device that waits to join is no hurry.
    @MainActor static var admin: Feed<AdminOverview> { .at("/api/tailscale/admin", every: .seconds(600)) }
}

private struct AccessView: View {
    let work: DeviceWork
    private let admin = Feeds.admin
    @Environment(Router.self) private var router
    @Local private var link: (label: String, text: String)?

    var body: some View {
        let busy = !work.busy.isEmpty, nodes = Node.current(), peers = Feeds.peers.value?.peers ?? [], devices = admin.value?.devices ?? []
        Group {
            if !peers.isEmpty {
                Panel("What each computer may do here") {
                    Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 8) {
                        GridRow { Text("Computer").frame(maxWidth: .infinity, alignment: .leading); Text("Connected"); Text("Messages"); Text("Tools of this computer") }.font(.callout).foregroundStyle(.secondary)
                        ForEach(peers) { peer in
                            Divider()
                            GridRow {
                                HStack { Text(peer.name).lineLimit(1); if peer.own != true { Text("someone else's").foregroundStyle(.secondary) } }
                                small("Connected: " + peer.name, peer.enabled) { PeerRules.set(peer, ["enabled": .bool($0)], work) }
                                small("Messages: " + peer.name, peer.allow?.chat == true || peer.allow?.mail == true) { PeerRules.messages(peer, $0, work) }
                                if peer.own == true { small("Tools: " + peer.name, peer.allow?.tools != false) { PeerRules.tools(peer, $0, work) } } else { Text("Never").foregroundStyle(.secondary) }
                            }
                        }
                    }.disabled(busy)
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 20) { signIn(nodes, devices, busy); account(devices, busy) }.frame(minWidth: 780)
                VStack(spacing: 20) { signIn(nodes, devices, busy); account(devices, busy) }
            }
            if !devices.isEmpty { people(devices.filter { $0.waiting != true }, busy) }
            let offers = devices.flatMap { device in (device.networks ?? []).map { (device, $0) } }
            if !offers.isEmpty {
                Panel("Offered networks") {
                    VStack(spacing: 8) {
                        ForEach(offers, id: \.1) { device, offer in
                            SwitchRow((["0.0.0.0/0", "::/0"].contains(offer.network) ? "Internet connection" : offer.network) + "  " + device.name, offer.allowed) { on in manage("network", device, ["network": .string(offer.network), "on": .bool(on)]) }
                        }
                    }.disabled(busy)
                }
            }
        }.following(admin)
    }
    private func small(_ title: String, _ value: Bool, _ change: @escaping @MainActor (Bool) -> Void) -> some View {
        Toggle(title, isOn: Binding(get: { value }, set: change)).labelsHidden().toggleStyle(.switch).controlSize(.small)
    }
    private func ask(_ body: [String: JSON]) async throws -> JSON? { let answer = try await DeviceWork.act("/api/tailscale/admin", body); await admin.refresh(); return answer }
    private func manage(_ action: String, _ device: AdminOverview.Device, _ more: [String: JSON] = [:]) {
        work.change { try await ask(["action": .string(action), "device": .string(device.id), "name": .string(device.name)].merging(more) { $1 }) }
    }
    private func signIn(_ nodes: [Node], _ devices: [AdminOverview.Device], _ busy: Bool) -> some View {
        let left = nodes.compactMap { node in node.device?.daysLeft.map { (node.id, $0) } }.sorted { $0.1 < $1.1 }
        return Panel("Sign-in left") {
            VStack(alignment: .leading, spacing: 9) {
                ForEach(left, id: \.0) { name, days in
                    HStack(spacing: 10) {
                        Text(name).lineLimit(1).frame(maxWidth: 150, alignment: .leading)
                        CapacityBar(fraction: Double(max(0, days)) / 180, color: days < 14 ? .markWaiting : .markNormal)
                        Text(days > 0 ? Words.many(days, "day") : "Expired").monospacedDigit().foregroundStyle(days < 14 ? Color.warningText : Color.secondary).frame(width: 68, alignment: .trailing)
                        if let device = devices.first(where: { $0.name == name }) { Button("Keep signed in") { manage("never_expire", device, ["on": true]) }.controlSize(.small).disabled(busy) }
                    }
                }
                if left.isEmpty { Text("No device has an end date").foregroundStyle(.secondary) }
            }
        }
    }
    private func account(_ devices: [AdminOverview.Device], _ busy: Bool) -> some View {
        Panel("Your Tailscale network") {
            VStack(alignment: .leading, spacing: 10) {
                if let error = admin.error { ProblemText(error) }
                if admin.value == nil { if admin.error == nil { Text("Loading…").foregroundStyle(.secondary) } }
                else if admin.value?.keySaved != true {
                    Text("Approving devices, allowing networks and inviting people need an access key of your Tailscale account.").fixedSize(horizontal: false, vertical: true)
                    HStack { Button("Make a key") { DeviceWork.open("https://login.tailscale.com/admin/settings/keys") }; Button("Save it in Settings") { router.open(.settings, "keys") } }
                } else {
                    ForEach(devices.filter { $0.waiting == true }) { device in
                        HStack { Text("\(Text(device.name).bold()) wants to join"); Spacer(); Button("Refuse") { manage("remove", device) }.buttonStyle(.borderless); Button("Approve") { manage("approve", device) } }.disabled(busy)
                    }
                    if let settings = admin.value?.settings, !settings.isNull {
                        ForEach([("approve_new_devices", "Approve every new device"), ("update_devices", "Keep Tailscale up to date on every device")], id: \.0) { key, title in
                            SwitchRow(title, settings[key].bool == true) { on in work.change { try await ask(["action": "set", "setting": .string(key), "on": .bool(on)]) } }.disabled(busy)
                        }
                    }
                    HStack {
                        Button("Invite a person") { fetch("Invitation", ["action": "invite"], "link") }
                        Button("Key for a new computer") { fetch("Join key, valid once for one day", ["action": "join_key"], "key") }
                    }.disabled(busy)
                    if let link { HStack { Text(link.text).font(.callout.monospaced()).lineLimit(2).textSelection(.enabled).accessibilityLabel(link.label); CopyButton(text: link.text) } }
                }
            }
        }
    }
    private func fetch(_ label: String, _ body: [String: JSON], _ field: String) {
        work.run { if let text = try await DeviceWork.act("/api/tailscale/admin", body)?[field].string { link = (label, text) }; return nil }
    }
    private func people(_ devices: [AdminOverview.Device], _ busy: Bool) -> some View {
        Panel("Devices of your Tailscale network") {
            Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 8) {
                GridRow { Text("Device").frame(maxWidth: .infinity, alignment: .leading); Text("Person"); Text("Never signs out"); Text("") }.font(.callout).foregroundStyle(.secondary)
                ForEach(devices) { device in
                    Divider()
                    GridRow {
                        HStack { Text(device.name).lineLimit(1); if device.oldVersion == true { Text("old version").foregroundStyle(Color.warningText) } }
                        Text(device.user ?? "").lineLimit(1)
                        small("Never signs out: " + device.name, device.neverExpires == true) { manage("never_expire", device, ["on": .bool($0)]) }
                        HStack {
                            Button("Share") { fetch("Share " + device.name, ["action": "invite", "device": .string(device.id)], "link") }
                            Button("Sign out") { manage("sign_out", device) }
                            Button("Remove") { manage("remove", device) }
                        }.buttonStyle(.borderless)
                    }
                }
            }.disabled(busy)
        }
    }
}
