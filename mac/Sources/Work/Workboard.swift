// The tasks of all agents as a list, board, dependencies, timeline or evidence. Native form of monitor-ui/agent-workspace.tsx (Workboard).
import SwiftUI

enum WorkFilter: String, CaseIterable {
    case all = "All", active = "Active", needsYou = "Needs you", done = "Done"
    func holds(_ item: WorkItem) -> Bool {
        switch self { case .all: true; case .active: !item.ended; case .needsYou: item.needsPerson; case .done: item.ended }
    }
}
enum WorkView: String, CaseIterable {
    case board = "Board", timeline = "Timeline", dependencies = "Dependencies", list = "List", evidence = "Evidence"
}

struct WorkboardPage: View {
    let task: String
    @Environment(Router.self) private var router
    private let workflows = Feeds.workflows, jobs = Feeds.jobs, runs = Feeds.runs
    @Local private var all: [WorkItem] = []
    @Local private var query = ""
    @Local private var filter = WorkFilter.all
    @Local private var project = ""
    @AppStorage("showing.tasks") private var shown = WorkView.board
    @Local private var period: ClosedRange<Double>?

    var body: some View {
        let item = all.first { $0.id == task }, updated = workflows.updated != nil && jobs.updated != nil
        ListDetail(showsDetail: item != nil || (!task.isEmpty && updated)) {
            VStack(spacing: 0) {
                filterBar
                if workflows.error != nil || jobs.error != nil {
                    Text("Some work data is unavailable; showing last received records.").font(.callout).foregroundStyle(Color.warningText)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.bottom, 8)
                }
                Divider()
                content(updated: updated).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        } detail: {
            if let item {
                TaskDetails(item: item, runs: runs, close: { select("") }).id(item.id)
            } else {
                VStack(spacing: 8) { Empty("This task is no longer in the records."); Button("Close details") { select("") } }
            }
        }
        .following(workflows).following(jobs).following(runs)
        .onChange(of: workflows.value?.workflows ?? [], initial: true) { rebuild() }
        .onChange(of: jobs.value?.jobs ?? []) { rebuild() }
        .searchable(text: $query, prompt: "Search tasks")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New task", systemImage: "plus") { router.open(.work, "tasks", "new") }.help("New task").keyboardShortcut("n")
            }
        }
    }
    private func rebuild() { all = WorkItem.all(workflows.value?.workflows ?? [], jobs.value?.jobs ?? []) }
    private func select(_ id: String) { router.open(Route(.work, "tasks", id), replacing: true) }

    /// Items of the chosen project that match the search.
    private var scoped: [WorkItem] {
        let search = query.trimmingCharacters(in: .whitespaces).lowercased()
        return all.filter { item in
            (project.isEmpty || item.project == project)
                && (search.isEmpty || [item.title, item.goal, item.agent, item.project, item.state].joined(separator: " ").lowercased().contains(search))
                && (period.map { p in taskSpan(item).map { $0.from <= p.upperBound && ($0.to ?? .infinity) >= p.lowerBound } ?? false } ?? true)
        }
    }
    private var filterBar: some View {
        // A narrow window turns the four choices into a menu.
        ViewThatFits(in: .horizontal) {
            filters(segmented: true)
            filters(segmented: false)
        }.padding(.horizontal, 16).padding(.vertical, 10)
    }
    private func filters(segmented: Bool) -> some View {
        let known = workflows.updated != nil && jobs.updated != nil || !all.isEmpty
        let projects = Array(Set(all.map(\.project))).sorted()
        let found = scoped
        return HStack(spacing: 10) {
                let choice = Picker("Show", selection: $filter) {
                    ForEach(WorkFilter.allCases, id: \.self) { f in Text(known ? "\(f.rawValue) \(found.filter(f.holds).count)" : f.rawValue).tag(f) }
                }.labelsHidden().fixedSize().help("Show")
                if segmented { choice.pickerStyle(.segmented) } else { choice }
            Spacer(minLength: 0)
            if projects.count > 1 {
                Picker("Project", selection: $project) {
                    Text("All projects").tag("")
                    ForEach(projects, id: \.self) { Text($0).lineLimit(1).tag($0) }
                }.labelsHidden().frame(width: 150).help("Project")
            }
            Picker("View", selection: $shown) { ForEach(WorkView.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.labelsHidden().fixedSize().help("View")
        }
    }

    @ViewBuilder private func content(updated: Bool) -> some View {
        let known = updated || !all.isEmpty, failed = workflows.error != nil || jobs.error != nil
        let items = scoped.filter(filter.holds)
        if !known {
            if failed { Empty("Tasks are not available right now. Nexus keeps trying; check Settings if it stays.", symbol: "checklist") }
            else { Skeleton(label: "Loading tasks…") }
        } else if all.isEmpty {
            Empty("No tasks yet. Start one with New task, or let an agent start it.", symbol: "checklist")
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if let period { PickedSpan(span: period) { self.period = nil }.padding([.horizontal, .top], 16) }
                if items.isEmpty { Empty("No matching tasks.", symbol: "checklist").frame(maxWidth: .infinity) } else { view(items) }
            }
        }
    }
    @ViewBuilder private func view(_ items: [WorkItem]) -> some View {
        switch shown {
        case .list: TaskTable(items: items, selected: task, select: select)
        case .board:
            PictureTitle(taskFinding(items)).padding([.horizontal, .top], 16)
            TaskBoard(items: items, selected: task, select: select)
        case .timeline:
            PictureTitle(taskFinding(items)).padding([.horizontal, .top], 16)
            TaskTimeline(items: items, selected: task, select: select) { period = $0 }
        case .dependencies: TaskDependencies(items: items, workflows: (workflows.value?.workflows ?? []).filter { project.isEmpty || ($0.project ?? $0.title) == project }, selected: task, select: select)
        case .evidence: TaskEvidence(items: items, selected: task, select: select)
        }
    }
}

private struct TaskRow: Identifiable {
    let item: WorkItem
    var id: String { item.id }
    var name: String { item.name }
    var agent: String { item.shortAgent }
    var state: String { item.state }
    var due: Date { item.deadline ?? .distantFuture }
}

private struct TaskTable: View {
    let items: [WorkItem], selected: String, select: (String) -> Void
    @Local private var order: [KeyPathComparator<TaskRow>] = []
    var body: some View {
        var rows = items.map(TaskRow.init)
        rows.sort(using: order)
        let due = items.contains { $0.deadline != nil }
        return Table(rows, selection: Binding(get: { selected.isEmpty ? nil : selected }, set: { select($0 ?? "") }), sortOrder: $order) {
            TableColumn("Task", value: \.name) { row in
                VStack(alignment: .leading, spacing: 1) {
                    Text(row.name).lineLimit(1).help(row.item.goal)
                    Text(row.item.project).font(.caption).foregroundStyle(.secondary).lineLimit(1).help(row.item.project)
                }
            }.width(min: 160, ideal: 240)
            TableColumn("Agent", value: \.agent) { row in Text(row.agent).lineLimit(1).truncationMode(.middle).help(row.item.agent) }.width(min: 70, ideal: 90)
            TableColumn("State", value: \.state) { row in StateLabel(row.state) }.width(min: 126, ideal: 130)
            TableColumn(due ? "Due" : "", value: \.due) { row in
                if let date = row.item.deadline { Text(date.formatted(.dateTime.month(.abbreviated).day())).monospacedDigit() }
            }.width(due ? 60 : 1)
        }.alternatingRowBackgrounds(.disabled)
            .copiesRow(selected.isEmpty ? nil : selected) { id in
                guard let row = rows.first(where: { $0.id == id }) else { return id }
                return [row.name, row.item.project, row.agent, row.state, id].joined(separator: "\t")
            }
    }
}
