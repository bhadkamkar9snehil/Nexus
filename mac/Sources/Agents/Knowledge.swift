// What agents may read about a project: search first, settings and new records on request.
// Native form of monitor-ui/fleet-knowledge.tsx (KnowledgeControls).
import SwiftUI

private enum KnowledgeSheet: Identifiable {
    case project(JSON), record, export(String)
    var id: String { switch self { case .project(let p): "project" + (p["id"].string ?? ""); case .record: "record"; case .export: "export" } }
}
private struct KnowledgeSearch: Equatable { var project = "", query = "", history = false, round = 0 }

struct KnowledgePage: View {
    @Local private var projects: [JSON]?
    @Local private var search = KnowledgeSearch()
    @Local private var rows: [JSON]?
    @Local private var kind = ""
    @Local private var sheet: KnowledgeSheet?
    @Local private var action = Action()
    @Local private var error = ""

    private var project: JSON? { projects?.first { $0["id"].string == search.project } }

    var body: some View {
        VStack(spacing: 0) {
            ProblemText(action.failed ? action.note : error).padding(.horizontal, 16).padding(.top, error.isEmpty && !action.failed ? 0 : 8)
            if search.project.isEmpty {
                Empty(projects == nil ? (error.isEmpty ? "Loading…" : "Projects appear here once Nexus answers.") : projects?.isEmpty == true ? "No projects yet. A project holds the decisions and facts its agents may read." : "Loading records…", symbol: "books.vertical")
                    .frame(maxHeight: .infinity)
            } else { filterBar; Divider(); records }
        }
        .searchable(text: $search.query, prompt: "Search records")
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                let none = search.project.isEmpty
                Button("New project", systemImage: "folder.badge.plus") { sheet = .project(Self.newProject) }.help("New project")
                if !none { Button("Add record", systemImage: "plus") { sheet = .record }.help("Add record") }
            }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .project(let start): ProjectSheet(start: start) { saved in await load(); choose(saved) }
            case .record: RecordSheet(project: search.project) { search.round += 1 }
            case .export(let text): ExportSheet(text: text)
            }
        }
        .task { await load(); if let first = projects?.first?["id"].string { choose(first) } }
        .task(id: search) {
            guard !search.project.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await find(search)
        }
    }
    private static let newProject: JSON = ["id": "", "revision": 0, "contextChars": 4000, "sharePeers": []]
    private func choose(_ id: String) {
        guard id != search.project else { search.round += 1; return }
        rows = nil; search.project = id
    }
    private func load() async {
        do { projects = try await API.get("/api/fleet/knowledge", as: JSON.self)["projects"].array; error = "" } catch { self.error = error.localizedDescription }
    }
    private func find(_ asked: KnowledgeSearch) async {
        do {
            let answer = try await API.post("/api/fleet/knowledge/search", ["project": .string(asked.project), "query": .string(asked.query), "history": .bool(asked.history), "limit": 100])
            guard !Task.isCancelled, asked == search else { return }
            rows = answer["records"].array; error = ""
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
    private func copyOut(_ record: String? = nil) {
        var body: [String: JSON] = ["project": .string(search.project)]
        if let record { body["recordId"] = .string(record) }
        action.run {
            let answer = try await API.post("/api/fleet/knowledge/export", .object(body))
            if answer["agent_gbrain_payload"].isNull { sheet = .export(answer["markdown"].string ?? "") }
            else {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                sheet = .export(String(decoding: try encoder.encode(answer["agent_gbrain_payload"]), as: UTF8.self))
            }
        }
    }

    private var filterBar: some View {
        HStack(spacing: 10) {
            Picker("Project", selection: Binding(get: { search.project }, set: choose)) {
                ForEach(projects?.compactMap { $0["id"].string } ?? [], id: \.self) { Text($0).lineLimit(1).tag($0) }
            }.labelsHidden().frame(maxWidth: 240, alignment: .leading).help("Project")
            Toggle("Replaced ones too", isOn: $search.history).toggleStyle(.checkbox)
            Spacer(minLength: 0)
            Button("Project settings") { if let project { sheet = .project(project) } }.disabled(project == nil)
            Button("Export") { copyOut() }.disabled(action.busy)
        }.padding(.horizontal, 16).padding(.vertical, 10)
    }
    @ViewBuilder private var records: some View {
        if let rows, !rows.isEmpty {
            // The choice lapses when the search no longer finds that kind.
            let picked = rows.contains { $0["kind"].string == kind } ? kind : ""
            ScrollView {
                // Inside the scroll view, so that its wrapping text never sets the height of the window.
                KindBars(rows: rows, picked: picked) { kind = $0 == picked ? "" : $0 }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rows.filter { picked.isEmpty || $0["kind"].string == picked }.enumerated()), id: \.offset) { _, record in KnowledgeRecord(record: record) { copyOut(record["id"].string) }; Divider() }
                }.padding(.horizontal, 16)
            }
        } else {
            Empty(rows == nil ? (error.isEmpty ? "Loading records…" : "Records could not be read.") : search.query.isEmpty ? "No records yet." : "No matching records.", symbol: "books.vertical").frame(maxHeight: .infinity)
        }
    }
}

private struct KnowledgeRecord: View {
    let record: JSON
    let export: () -> Void
    var body: some View {
        let replaced = (record["superseded"].number ?? 0) != 0
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(record["title"].string ?? "").fontWeight(.semibold).lineLimit(2).help(record["title"].string ?? "")
                Spacer(minLength: 8)
                StateLabel(replaced ? "superseded" : record["state"].string ?? "", label: replaced ? "Replaced" : nil)
            }
            Text(record["body"].string ?? "").textSelection(.enabled)
            More(Words.plain(record["kind"].string ?? ""), note: record["created"].number.map(ago)) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Source: \(record["source"].string ?? ""). Written by \(record["author"].string ?? "").")
                    if let created = record["created"].number { Text(Words.date(created).formatted(date: .long, time: .shortened)) }
                    Text(record["id"].string ?? "").font(.callout.monospaced())
                    Button("Export record", action: export)
                }.textSelection(.enabled)
            }
        }.padding(.vertical, 6)
    }
}

/// How many records there are of each kind; choosing one shows only those.
private struct KindBars: View {
    let rows: [JSON], picked: String, pick: (String) -> Void
    var body: some View {
        let counts = Dictionary(grouping: rows) { $0["kind"].string ?? "" }.map { ($0.key, $0.value.count) }.sorted { ($1.1, $0.0) < ($0.1, $1.0) }
        let most = counts.first?.1 ?? 1, unchecked = rows.filter { ["proposal", "uncertain"].contains($0["state"].string) && ($0["superseded"].number ?? 0) == 0 }.count
        VStack(alignment: .leading, spacing: 8) {
            PictureTitle(Words.many(rows.count, "record") + (unchecked > 0 ? ", \(unchecked) not yet checked" : ""))
            ChipFlow(spacing: 8) {
                ForEach(counts, id: \.0) { name, count in
                    Button { pick(name) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(Words.plain(name)) \(count)").font(.callout).monospacedDigit()
                            CapacityBar(fraction: Double(count) / Double(most), color: picked == name ? .markActive : .markQuiet).frame(width: 90)
                        }.padding(6).background(picked == name ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 6)).contentShape(.rect)
                    }.buttonStyle(.plain).help(picked == name ? "Show all kinds" : "Show only \(Words.plain(name).lowercased())").accessibilityAddTraits(picked == name ? .isSelected : [])
                }
            }
        }.padding(.horizontal, 16).padding(.top, 10).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Title, form, and Cancel beside the button that does it.
private struct KnowledgeForm<Fields: View>: View {
    let title: String, confirm: String, ready: Bool, problem: String
    let run: () -> Void
    @ViewBuilder let fields: () -> Fields
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(spacing: 0) {
            Text(title).font(.headline).lineLimit(1).padding(.top, 16).accessibilityAddTraits(.isHeader)
            Form { fields(); ProblemText(problem) }.formStyle(.grouped)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(confirm, action: run).buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(!ready)
            }.padding(16)
        }.frame(width: 520).frame(maxHeight: 560)
    }
}

private struct ProjectSheet: View {
    let start: JSON
    let saved: (String) async -> Void
    @Local private var project: JSON
    @Local private var action = Action()
    @Environment(\.dismiss) private var dismiss
    init(start: JSON, saved: @escaping (String) async -> Void) { self.start = start; self.saved = saved; _project = Local(wrappedValue: start) }

    var body: some View {
        let known = (project["revision"].int ?? 0) > 0, name = project["id"].string ?? ""
        KnowledgeForm(title: known ? name + " settings" : "New project", confirm: "Save project", ready: !action.busy && !name.trimmingCharacters(in: .whitespaces).isEmpty,
                      problem: action.failed ? action.note : "", run: save) {
            if !known { TextField("Name", text: $project.text("id")) }
            TextField("Folder on this computer", text: $project.text("folder"), prompt: Text("Full path"))
            TextField("Computers that may read it", text: $project.commas("sharePeers"), prompt: Text("Only this one"))
            TextField("Most text to give an agent", text: $project.number("contextChars"))
            if start["folder"].string?.isEmpty == false, start["folderExists"].bool == false { ProblemText("This folder was not found on this computer.") }
        }
    }
    private func save() {
        var body = project
        body[field: "sharePeers"] = .init(project["sharePeers"].strings.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
        action.run {
            let answer = try await API.post("/api/fleet/knowledge/config", body)
            await saved(answer["id"].string ?? body["id"].string ?? "")
            dismiss()
        }
    }
}

private struct RecordSheet: View {
    let project: String
    let saved: () -> Void
    @Local private var record: JSON = ["kind": "decision", "state": "proposal", "title": "", "body": "", "source": "", "task": "", "supersedes": ""]
    @Local private var action = Action()
    @Local private var asking = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let filled = ["title", "body", "source"].allSatisfy { !(record[$0].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        KnowledgeForm(title: "New record in " + project, confirm: "Add record", ready: filled && !action.busy, problem: action.failed ? action.note : "",
                      run: { if record["state"].string == "verified" { asking = true } else { save() } }) {
            TextField("Title", text: $record.text("title"))
            LongField(label: "What agents should know", text: $record.text("body"), lines: 4)
            TextField("Where it comes from", text: $record.text("source"), prompt: Text("Issue, commit or document"))
            Picker("Kind", selection: $record.text("kind")) { ForEach(["fact", "constraint", "decision", "blocker", "assumption", "lesson", "evidence"], id: \.self) { Text(Words.plain($0)).tag($0) } }
            Picker("How sure", selection: $record.text("state")) { Text("Proposal").tag("proposal"); Text("Uncertain").tag("uncertain"); Text("Checked by me").tag("verified") }
            More("Options") {
                VStack(alignment: .leading, spacing: 8) {
                    TextField("Only for task", text: $record.text("task"), prompt: Text("Task ID, or the whole project"))
                    TextField("Replaces record", text: $record.text("supersedes"), prompt: Text("Record ID"))
                }
            }
        }
        .confirmationDialog("Record this as checked by you?", isPresented: $asking, titleVisibility: .visible) {
            Button("Record it", action: save)
            Button("Cancel", role: .cancel) {}
        }
    }
    private func save() {
        var body: [String: JSON] = ["project": .string(project), "author": "operator"]
        for key in ["kind", "state", "title", "body", "source"] { body[key] = record[key] }
        let task = (record["task"].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !task.isEmpty { body["task"] = .string(task) }
        if let old = record["supersedes"].string, !old.isEmpty { body["supersedes"] = .string(old) }
        let path = "/api/fleet/knowledge/" + (record["state"].string == "verified" ? "verify" : "append")
        action.run {
            try await API.post(path, .object(body))
            saved()
            dismiss()
        }
    }
}

private struct ExportSheet: View {
    let text: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Export").font(.headline).accessibilityAddTraits(.isHeader)
            TextEditor(text: .constant(text)).font(.callout.monospaced()).accessibilityLabel("Export")
            HStack { Spacer(); Button("Close") { dismiss() }.keyboardShortcut(.cancelAction) }
        }.padding(16).frame(width: 560, height: 420)
    }
}
