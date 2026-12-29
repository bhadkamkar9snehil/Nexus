// Which page is open. Five places, each with the tabs in its toolbar; the same list and the same earlier addresses as
// monitor-ui/routes.ts, because notifications, the menu and links in messages use them.
import SwiftUI

enum Place: String, CaseIterable, Identifiable {
    case activity, messages, work, agents, settings
    var id: Self { self }
    var label: String { self == .activity ? "Home" : rawValue.capitalized }
    var symbol: String {
        switch self { case .activity: "house"; case .messages: "bubble.left.and.bubble.right"; case .work: "checklist"; case .agents: "sparkles"; case .settings: "gearshape" }
    }
    var tabs: [(id: String, label: String)] {
        switch self {
        case .activity: [("now", "Overview"), ("calls", "Calls"), ("review", "Review"), ("usage", "Usage"), ("health", "Health")]
        case .messages: []
        case .work: [("tasks", "Tasks"), ("workflows", "Workflows"), ("commands", "Commands")]
        case .agents: [("agents", "Agents"), ("automation", "Automation"), ("knowledge", "Knowledge"), ("tools", "Tools"), ("rules", "Rules & limits")]
        case .settings: [("general", "General"), ("devices", "Devices"), ("updates", "Updates"), ("keys", "Keys"), ("guide", "Guide")]
        }
    }
}
struct Route: Equatable, Hashable {
    var place = Place.activity, tab = "now", arg = ""
    init(_ place: Place, _ tab: String = "", _ arg: String = "") {
        self.place = place
        self.tab = place.tabs.first { $0.id == tab }?.id ?? place.tabs.first?.id ?? ""
        self.arg = arg
    }
    /// Reads an address such as `work/tasks/<key>`, `#/messages/<computer>`, or one from before the five places.
    init(address: String) {
        let parts = address.drop { $0 == "#" || $0 == "/" }.split(separator: "/", omittingEmptySubsequences: false).map { $0.removingPercentEncoding ?? "" } + ["", "", ""]
        let (first, a, b) = (parts[0], parts[1], parts[2])
        switch first {
        case "overview": self.init(.activity, a == "activity" ? "calls" : a, b)
        case "observability": self.init(.activity, "calls", a)
        case "health", "usage": self.init(.activity, first)
        case "tasks": self.init(.work, "commands")
        case "workflows": self.init(.work, "workflows", a)
        case "workboard": self.init(.work, "tasks", a)
        case "fleet": self.init(.agents, "agents")
        case "tools": self.init(.agents, "tools")
        case "inbox", "messages", "mail": self.init(.messages, "", a)
        case "peers": self.init(.settings, "devices")
        case "updates": self.init(.settings, "updates")
        default: self.init(Place(rawValue: first) ?? .activity, a, b)
        }
    }
    var address: String { ([place.rawValue] + (place == .messages ? [] : [tab]) + (arg.isEmpty ? [] : [arg])).map(API.part).joined(separator: "/") }
}

@MainActor @Observable final class Router {
    private(set) var route = Route(.activity)
    private var past: [Route] = []
    private var future: [Route] = []
    var canGoBack: Bool { !past.isEmpty }
    var canGoForward: Bool { !future.isEmpty }
    /// `replacing` keeps the step out of the history, for example when a list only changes its selection.
    func open(_ next: Route, replacing: Bool = false) {
        guard next != route else { return }
        if !replacing { past.append(route); future = []; if past.count > 100 { past.removeFirst() } }
        route = next
    }
    func open(_ place: Place, _ tab: String = "", _ arg: String = "") { open(Route(place, tab, arg)) }
    func open(address: String) { open(Route(address: address)) }
    func back() { if let last = past.popLast() { future.append(route); route = last } }
    func forward() { if let next = future.popLast() { past.append(route); route = next } }
}
