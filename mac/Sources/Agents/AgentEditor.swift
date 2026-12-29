// One agent of this computer. Changes are kept until "Save changes". Native form of monitor-ui/agent-editor.tsx.
import SwiftUI

struct AgentEditor: View {
    @Binding var profile: JSON
    let runtime: FleetRuntime?
    let accounts: [JSON]
    let options: (skills: [String], projects: [String])
    let remove: () -> Void
    let close: () -> Void
    @Local private var asking = false
    @Local private var folders: [JSON] = []
    @Local private var typed = false

    private var name: String { profile["id"].string ?? "" }
    private var kind: String { profile["runtime"].string ?? "claude" }
    private var suspended: Bool { kind == "antigravity" }

    var body: some View {
        VStack(spacing: 0) {
            DetailHead(title: name.isEmpty ? "New agent" : name, close: close) { EmptyView() }.padding([.horizontal, .top], 16)
            Form {
                Section {
                    TextField("Name", text: Binding(get: { name }, set: { profile[field: "id"] = .string(String($0.prefix(40))) }))
                    Picker("Runtime", selection: runtimeChoice) {
                        ForEach((suspended ? ["antigravity"] : []) + ["claude", "codex", "hermes"], id: \.self) { Text(Words.plain($0) + ($0 == "antigravity" ? " (suspended)" : "")).tag($0) }
                    }.disabled(suspended)
                    model
                    workspace
                    Toggle("Enabled", isOn: Binding(get: { profile["enabled"].bool == true && !suspended }, set: { profile[field: "enabled"] = .bool($0) })).disabled(suspended)
                    HintToggle("Full execution", hint: "Lets the agent run commands and change files", isOn: $profile.flag("allowFull"))
                }
                Section {
                    More("What it may work on") { work }
                    More("How it runs") { howItRuns }
                    More("Memory it needs") { resources }
                }
                Section { Button("Remove", role: .destructive) { if name.isEmpty { remove() } else { asking = true } } }
            }.formStyle(.grouped)
        }
        .confirmationDialog("Remove \(name) from this computer?", isPresented: $asking, titleVisibility: .visible) {
            Button("Remove", role: .destructive, action: remove)
            Button("Cancel", role: .cancel) {}
        }
        .task {
            let known = try? await API.get("/api/fleet/knowledge", as: JSON.self)
            folders = (known?["projects"].array ?? []).filter { $0["folder"].string?.isEmpty == false }
        }
    }

    /// Another runtime starts from its own defaults.
    private var runtimeChoice: Binding<String> {
        Binding(get: { kind }, set: { next in
            guard next != kind else { return }
            for (key, value) in [("runtime", JSON.string(next)), ("executable", .null), ("accountBucket", .null), ("provider", .null), ("adapterOptIn", false), ("effort", .null), ("chatMode", "off"), ("model", .null)] {
                profile[field: key] = value
            }
        })
    }
    @ViewBuilder private var model: some View {
        let value = profile["model"].string ?? "", models = runtime?.models ?? []
        if models.isEmpty {
            TextField("Model", text: $profile.text("model", emptyIsNull: true), prompt: Text("Newest default"))
        } else {
            Picker("Model", selection: $profile.text("model", emptyIsNull: true)) {
                Text("Newest default").tag("")
                ForEach((value.isEmpty || models.contains(value) ? [] : [value]) + models, id: \.self) { Text($0).tag($0) }
            }
        }
    }
    /// A registered project folder, or a typed path for anything else.
    @ViewBuilder private var workspace: some View {
        let value = profile["workspace"].string ?? ""
        let known = folders.first { $0["folder"].string == value }, custom = typed || (!value.isEmpty && known == nil)
        Picker("Folder", selection: Binding(get: { custom ? "__custom" : value }, set: { next in
            typed = next == "__custom"
            if !typed { profile[field: "workspace"] = next.isEmpty ? .null : .string(next) }
        })) {
            Text("None").tag("")
            ForEach(folders.compactMap { $0["folder"].string }, id: \.self) { folder in Text(folders.first { $0["folder"].string == folder }?["id"].string ?? folder).tag(folder) }
            Text("Another folder…").tag("__custom")
        }
        if custom { TextField("Folder path", text: $profile.text("workspace", emptyIsNull: true), prompt: Text("Full path")) }
    }
    private var work: some View {
        VStack(alignment: .leading, spacing: 14) {
            ChipPicker(label: "Kinds of work", selection: $profile.list("capabilities"), options: FleetChoices.kinds)
            ChipPicker(label: "Skills", selection: $profile.list("skills"), options: options.skills, addLabel: "Add skill")
            ChipPicker(label: "Projects", selection: $profile.list("projects"), options: options.projects, addLabel: "Add project")
            ChipPicker(label: "Team roles", selection: $profile.list("roles"), options: FleetChoices.roles)
            ChipPicker(label: "Answers to @names", selection: $profile.list("aliases"), options: [], addLabel: "Add name")
        }
    }
    @ViewBuilder private var howItRuns: some View {
        VStack(alignment: .leading, spacing: 10) {
            if kind == "hermes" {
                TextField("Hermes provider", text: $profile.text("provider", emptyIsNull: true), prompt: Text("The one already set up"))
                HintToggle("Run without a window", hint: "Full tasks only; not yet tested live", isOn: $profile.flag("adapterOptIn"))
            } else {
                Picker("Effort", selection: $profile.text("effort", emptyIsNull: true)) {
                    ForEach(["", "low", "medium", "high", "xhigh", "max"], id: \.self) { Text($0.isEmpty ? "Default" : Words.plain($0)).tag($0) }
                }
                Picker("Your messages", selection: Binding(get: { profile["chatMode"].string ?? "off" }, set: { profile[field: "chatMode"] = .string($0) })) {
                    Text("One by one").tag("off"); Text("Grouped").tag("batch"); Text("Grouped, same session").tag("resume")
                }.help("Grouped: several messages in one new, read-only turn. Same session: several messages in one read-only turn of the last session.")
            }
            Picker("Folder for Full execution", selection: Binding(get: { profile["workspaceMode"].string ?? "exclusive" }, set: { profile[field: "workspaceMode"] = .string($0) })) {
                Text("The folder itself").tag("exclusive"); Text("A Git worktree").tag("worktree")
            }.help("The folder itself: one run at a time. A Git worktree: a separate copy of a clean repository.")
            Picker("Subscription", selection: $profile.text("accountBucket", emptyIsNull: true)) {
                Text("Not shared").tag("")
                ForEach(accounts.filter { $0["runtime"].string == kind }.compactMap { $0["id"].string }, id: \.self) { Text($0).tag($0) }
            }
            TextField("Priority, 0 to 100", text: $profile.number("priority"))
            TextField("Longest prompt, in characters", text: $profile.number("maxPromptChars"))
            TextField("Tokens per hour", text: $profile.number("maxReportedTokensPerHour", optional: true), prompt: Text("No limit"))
            TextField("Program path", text: $profile.text("executable", emptyIsNull: true), prompt: Text("Found automatically"))
        }
    }
    private var resources: some View {
        let needs = Binding<JSON>(get: { profile["resources"].isNull ? ["ramMiB": 0, "gpuMiB": 0, "gpuIndex": 0, "exclusive": []] : profile["resources"] }, set: { profile[field: "resources"] = $0 })
        return VStack(alignment: .leading, spacing: 10) {
            TextField("Memory (MB)", text: needs.number("ramMiB"))
            TextField("GPU memory (MB)", text: needs.number("gpuMiB"))
            if (needs.wrappedValue["gpuMiB"].number ?? 0) > 0 { TextField("GPU number", text: needs.number("gpuIndex")) }
            TextField("Things only one agent may use", text: needs.commas("exclusive"), prompt: Text("Separated by commas"))
        }
    }
}
