// Which page is open. Six tabs, some with views of their own; the same list and the same earlier addresses as
// monitor-ui/routes.ts, because notifications, the menu and links in messages use them.
import SwiftUI

enum Place: String, CaseIterable, Identifiable {
    case home, devices, messages, calls, tools, settings
    var id: Self { self }
    var label: String { rawValue.capitalized }
    /// The parts of Settings stand on one page on Windows; their addresses are the same.
    var tabs: [(id: String, label: String)] {
        switch self {
        case .home, .messages, .tools: []
        case .devices: [("all", "All"), ("sharing", "Sharing"), ("network", "Network"), ("access", "Access")]
        case .calls: [("sessions", "Sessions"), ("calls", "Calls"), ("commands", "Commands"), ("review", "Review"), ("usage", "Usage")]
        case .settings: [("general", "General"), ("apps", "Apps"), ("keys", "Keys"), ("updates", "Updates"), ("health", "Health")]
        }
    }
}
struct Route: Equatable, Hashable {
    var place = Place.home, tab = "", arg = ""
    init(_ place: Place, _ tab: String = "", _ arg: String = "") {
        self.place = place
        self.tab = place.tabs.first { $0.id == tab }?.id ?? place.tabs.first?.id ?? ""
        self.arg = arg
    }
    /// Reads an address such as `calls/calls/<id>`, `#/messages/<computer>`, or one from an earlier version.
    init(address: String) {
        let parts = address.drop { $0 == "#" || $0 == "/" }.split(separator: "/", omittingEmptySubsequences: false).map { $0.removingPercentEncoding ?? "" } + ["", "", ""]
        let (first, a, b) = (parts[0], parts[1], parts[2])
        switch first {
        case "overview": self = a == "activity" ? Route(.calls, "calls", b) : Route(.home)
        case "activity": self = a == "health" ? Route(.settings, "health") : a.isEmpty || a == "now" ? Route(.home) : Route(.calls, a, b)
        case "observability": self.init(.calls, "calls", a)
        case "health", "updates": self.init(.settings, first)
        case "usage": self.init(.calls, "usage")
        case "tasks", "work", "workboard", "workflows": self.init(.calls, "commands")
        case "fleet": self.init(.settings, "apps")
        case "agents": self = a == "tools" ? Route(.tools) : Route(.settings, "apps")
        case "inbox": self.init(.messages, "", a)
        case "peers": self.init(.devices)
        case "settings" where a == "devices": self.init(.devices)
        default:
            let place = Place(rawValue: first) ?? .home
            self.init(place, place.tabs.isEmpty ? "" : a, place.tabs.isEmpty ? a : b)
        }
    }
    var address: String { ([place.rawValue] + (tab.isEmpty ? [] : [tab]) + (arg.isEmpty ? [] : [arg])).map(API.part).joined(separator: "/") }
}

@MainActor @Observable final class Router {
    private(set) var route = Route(.home)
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
