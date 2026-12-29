import SwiftUI

private struct KeyInfo: Decodable { var root: String?, keySaved: Bool?, tools: [String]?, keys: [String]?, mapping: [String: String]? }

/// Keys go to the Keychain through mac/host.mjs; they are typed into secure fields and never shown.
struct KeysSettings: View {
    @Local private var info: KeyInfo?
    @Local private var action = Action()
    @Local private var key = ""
    @Local private var alias = ""
    @Local private var named = ""
    @Local private var tool = ""
    @Local private var assigned = ""

    var body: some View {
        let keys = info?.keys ?? [], mapping = info?.mapping ?? [:]
        SettingsForm {
            Section {
                HStack {
                    SecureField("TypeSafe key", text: $key, prompt: Text("TypeSafe key")).labelsHidden().textFieldStyle(.roundedBorder).onSubmit { if !blank(key) { saveKey() } }
                    Button("Save key") { saveKey() }.disabled(action.busy || blank(key))
                }
                ActionNote(action: action)
            } header: {
                Text("TypeSafe key")
            } footer: {
                SettingsNote(info == nil ? "Checking…" : info?.keySaved == true ? "Saved. A new key replaces it." : "Not saved yet. Jev needs it.")
            }
            Section {
                More("Other keys for some tools", note: keys.isEmpty ? nil : "\(keys.count)") {
                    VStack(alignment: .leading, spacing: 10) {
                        TextField("Key name", text: $alias).onChange(of: alias) { _, value in if value.count > 40 { alias = String(value.prefix(40)) } }
                        SecureField("Key", text: $named)
                        Button("Save this key") { saveNamed() }.disabled(action.busy || blank(alias) || blank(named))
                        if !keys.isEmpty {
                            Divider()
                            Picker("Tool", selection: $tool) { ForEach(info?.tools ?? [], id: \.self) { Text($0).tag($0) } }
                            Picker("Uses key", selection: $assigned) {
                                Text("The main key").tag("")
                                ForEach(keys, id: \.self) { Text($0).tag($0) }
                            }
                            Button("Use this key") { send(["type": "assign", "tool": .string(tool), "alias": .string(assigned)]) }
                                .disabled(action.busy || tool.isEmpty || assigned == (mapping[tool] ?? ""))
                        }
                    }.textFieldStyle(.roundedBorder)
                }
                More("Repair Nexus") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Sets up search, desktop control and the connections to Codex and Claude again. Your own settings stay.").fixedSize(horizontal: false, vertical: true)
                        if let root = info?.root { SettingsNote(root) }
                        Button(action.busy ? "Working…" : "Repair") { send(["type": "setup"]) }.disabled(action.busy)
                    }
                }
            }
        }
        .task { send(["type": "status"]) }
        .onChange(of: tool) { _, _ in assigned = info?.mapping?[tool] ?? "" }
    }
    private func blank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespaces).isEmpty }
    private func saveKey() {
        send(["type": "saveKey", "key": .string(key)]) { key = "" }
    }
    private func saveNamed() {
        send(["type": "saveNamedKey", "alias": .string(alias.trimmingCharacters(in: .whitespaces)), "key": .string(named)]) { named = ""; alias = "" }
    }
    /// One request to the settings program; `clear` empties the fields only when it worked.
    private func send(_ request: JSON, clear: @escaping @MainActor () -> Void = {}) {
        action.run {
            let reply = try await API.host(request)
            clear()
            if !reply["info"].isNull {
                let new = try reply["info"].decoded(as: KeyInfo.self)
                info = new
                if tool.isEmpty { tool = new.tools?.first ?? "" }
                assigned = new.mapping?[tool] ?? ""
            }
            action.note = reply["message"].string ?? ""
        }
    }
}
