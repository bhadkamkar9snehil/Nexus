import SwiftUI

private struct LocalAgents: Decodable, Sendable {
    struct Config: Decodable, Sendable {
        struct Profile: Decodable, Sendable { var id: String, enabled: Bool? }
        var profiles: [Profile]?
    }
    var config: Config?
}

/// This computer and the paired ones: what each may do here, and pairing.
struct DevicesSettings: View {
    private let peers = Feeds.peers
    @Local private var agents: [String] = []
    @Local private var action = Action()
    @Local private var pairing = false
    @Local private var selected: String? // nil: the first paired computer; "": this one

    var body: some View {
        Group {
            if let info = peers.value { form(info) }
            else if let error = peers.error { Empty(error + " Nexus keeps trying.", symbol: "exclamationmark.triangle") }
            else { HomePlaceholder() }
        }
        .following(peers)
        .task {
            // Without the list only the default agent can be chosen.
            let found: LocalAgents? = try? await API.get("/api/fleet?local=1")
            agents = found?.config?.profiles?.filter { $0.enabled == true }.map(\.id) ?? []
        }
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button { run { try await API.post("/api/peers/refresh") } } label: { Label("Look for devices", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon) }
                    .disabled(action.busy || peers.value == nil)
                Button { pairing = true } label: { Label("Pair a computer", systemImage: "plus").labelStyle(.titleAndIcon) }
                    .disabled(peers.value == nil)
            }
        }
        .sheet(isPresented: $pairing) { PairSheet() }
    }

    private func form(_ info: PeerInfo) -> some View {
        SettingsForm {
            if let error = peers.error { SettingsNote(error) }
            if !action.note.isEmpty { ActionNote(action: action) }
            let peers = mapOrder(info.peers)
            let chosen = selected == "" ? nil : peers.first { $0.name == selected } ?? peers.first
            Section { map(info, peers, chosen) }
            if peers.isEmpty {
                Empty("No computers paired yet. Pair one to send messages and use its tools.", symbol: "desktopcomputer")
            } else if let chosen {
                DeviceEntry(peer: chosen, responder: info.responder, agents: agents, busy: action.busy, run: run).id(chosen.name)
            }
            own(info)
        }
    }

    private func map(_ info: PeerInfo, _ peers: [Peer], _ chosen: Peer?) -> some View {
        let center = MapNode(id: "", name: info.own?.name ?? "This computer", symbol: "laptopcomputer", state: nil, label: nil, facts: "This computer")
        let others = peers.map { peer in
            let facts = [peer.routeName.map { "over " + $0 }, peer.own == true ? nil : "belongs to someone else"]
            return MapNode(id: peer.name, name: peer.name, symbol: "desktopcomputer", state: peer.status.lowercased(), label: peer.status,
                           facts: facts.compactMap { $0 }.joined(separator: " · "), link: peer.mapLink)
        }
        return ComputerMap(center: center, others: others, selected: chosen?.name ?? "") { selected = $0.id }
    }

    private func own(_ info: PeerInfo) -> some View {
        let answers = info.responder?.enabled == true
        return Section {
            SettingsSwitch("Let agents answer messages", hint: "Agents here reply when a message arrives", value: answers) { on in
                run { try await API.post("/api/responder", ["enabled": .bool(on)]) }
            }
            if answers {
                SettingsSwitch("Answers may use Full execution", hint: "Agents can run commands and change files while they answer", value: info.responder?.autonomy == "full") { full in
                    run { try await API.post("/api/responder", ["autonomy": .string(full ? "full" : "safe")]) }
                }
            }
            if let addresses = info.own?.addresses, !addresses.isEmpty { SettingsNote(addresses.joined(separator: ", ")) }
        } header: {
            VStack(alignment: .leading, spacing: 2) {
                Text(info.own?.name ?? "This computer").lineLimit(1).truncationMode(.middle).help(info.own?.name ?? "")
                Text("This computer. " + (info.own?.tailscale == true ? "Connected to Tailscale" : "Not connected to Tailscale"))
                    .font(.callout).foregroundStyle(.secondary).fontWeight(.regular)
            }
        }
        .disabled(action.busy)
    }

    /// One change at a time; the list is read again after it.
    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        action.run {
            try await work()
            await peers.refresh()
        }
    }
}

/// What the paired computer chosen on the map may do here.
private struct DeviceEntry: View {
    let peer: Peer, responder: Responder?, agents: [String], busy: Bool
    let run: (@escaping @MainActor () async throws -> Void) -> Void
    @Environment(Router.self) private var router
    @Local private var askingTools = false
    @Local private var askingRemove = false

    var body: some View {
        Section {
            details
        } header: {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(peer.name).lineLimit(1).truncationMode(.middle).help(peer.name)
                    let facts = [peer.routeName.map { "over " + $0 }, peer.own == true ? nil : "belongs to someone else"].compactMap { $0 }
                    if !facts.isEmpty { Text(facts.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary).fontWeight(.regular) }
                }
                Spacer(minLength: 8)
                StateLabel(peer.status.lowercased(), label: peer.status)
            }
        }
        .confirmationDialog("Let \(peer.name) control this computer? Agents there can run commands and use files and apps here with your account.", isPresented: $askingTools, titleVisibility: .visible) {
            Button("Allow", role: .destructive) { set(["allow": ["tools": true]]) }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Remove \(peer.name)? It can be paired again later.", isPresented: $askingRemove, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { run { try await API.post("/api/peers/remove", ["name": .string(peer.name)]) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    @ViewBuilder private var details: some View {
        let allow = peer.allow, replies = peer.responder?.enabled != false
        Group {
            SettingsSwitch("Connected", hint: "Off stops everything between the two computers", value: peer.enabled) { set(["enabled": .bool($0)]) }
            SettingsSwitch("Messages", value: allow?.chat == true || allow?.mail == true) { set(["allow": ["chat": .bool($0), "mail": .bool($0)]]) }
            if peer.own == true {
                SettingsSwitch("May use this computer's tools", hint: "Agents there can run commands and use files and apps here", value: allow?.tools != false) { on in
                    if on { askingTools = true } else { set(["allow": ["tools": false]]) }
                }
            }
            if responder?.enabled == true {
                SettingsSwitch("Agents here answer its messages", value: replies) { reply(["enabled": .bool($0)]) }
                if replies {
                    if peer.own == true {
                        Picker("Agent that answers", selection: Binding(get: { peer.responder?.agentId ?? "" }, set: { reply(["agentId": $0.isEmpty ? .null : .string($0)]) })) {
                            Text("Default agent").tag("")
                            ForEach(choices, id: \.self) { Text($0).tag($0) }
                        }
                    }
                    Picker("Answers may use", selection: Binding(get: { peer.responder?.autonomy ?? "" }, set: { reply(["autonomy": $0.isEmpty ? .null : .string($0)]) })) {
                        Text("Same as this computer").tag("")
                        Text("Reading only").tag("safe")
                        Text("Full execution").tag("full")
                    }
                }
            }
            HStack {
                Button("Open messages") { router.open(.messages, "", peer.name) }.buttonStyle(.link)
                Spacer()
                Button("Remove", role: .destructive) { askingRemove = true }.buttonStyle(.borderless)
            }
        }.disabled(busy)
    }
    /// A chosen agent stays in the list even when this computer no longer offers it.
    private var choices: [String] {
        guard let chosen = peer.responder?.agentId, !chosen.isEmpty, !agents.contains(chosen) else { return agents }
        return agents + [chosen]
    }
    private func set(_ change: [String: JSON]) {
        var body = change
        body["name"] = .string(peer.name)
        run { try await API.post("/api/peers/set", .object(body)) }
    }
    private func reply(_ change: [String: JSON]) {
        var body = change
        body["peer"] = .string(peer.name)
        run { try await API.post("/api/responder", .object(body)) }
    }
}
