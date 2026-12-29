// What the service says about agents on all computers. Settings stay as plain JSON so saving keeps every field, also
// those this page does not show. Same shapes as monitor-ui/fleet-types.ts.
import SwiftUI

struct FleetAgent: Decodable, Identifiable, Hashable, Sendable {
    var address: String, id: String, peer: String, runtime: String, model: String?, enabled: Bool?, available: Bool?, busy: Bool?, adapter: String?, recentTurns: Int?, maxTurnsPerHour: Int?
    var state: String {
        enabled != true ? "disabled" : available != true ? "not installed" : adapter != "supported" ? "not verified" : busy == true ? "busy" : maxTurnsPerHour.map { (recentTurns ?? 0) >= $0 } == true ? "turn limit reached" : "ready"
    }
}
struct FleetRuntime: Decodable, Hashable, Sendable {
    var runtime: String, available: Bool?, modelCatalog: JSON?
    /// Model names the runtime reports; empty when it does not say.
    var models: [String] { modelCatalog?["models"].array.compactMap { $0["id"].string } ?? [] }
}
struct FleetPeer: Decodable, Hashable, Sendable { var peer: String, status: String? }
struct FleetInventory: Decodable, Sendable {
    let own: String, checking: Bool?, agents: [FleetAgent], peers: [FleetPeer], runtimes: [FleetRuntime], config: JSON, accounts: [JSON]
    private enum CodingKeys: String, CodingKey { case own = "self", checking, agents, peers, runtimes, config, accounts }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        own = try values.decodeIfPresent(String.self, forKey: .own) ?? "This computer"
        checking = try values.decodeIfPresent(Bool.self, forKey: .checking)
        agents = try values.decodeIfPresent([FleetAgent].self, forKey: .agents) ?? []
        peers = try values.decodeIfPresent([FleetPeer].self, forKey: .peers) ?? []
        runtimes = try values.decodeIfPresent([FleetRuntime].self, forKey: .runtimes) ?? []
        config = try values.decodeIfPresent(JSON.self, forKey: .config) ?? .null
        accounts = try values.decodeIfPresent([JSON].self, forKey: .accounts) ?? []
    }
    static let path = "/api/fleet"
    @MainActor static var feed: Feed<FleetInventory> { .at(path, every: .seconds(30)) }
}

enum FleetChoices {
    static let kinds = ["chat", "research", "plan", "implement", "test", "review", "other"]
    static let roles = ["planner", "developer", "tester", "reviewer", "docs", "operations"]
    /// Skills and projects already in use, offered as choices.
    static func suggestions(profiles: [JSON], jobs: [Job]) -> (skills: [String], projects: [String]) {
        var seen = Set<String>()
        let skills = (["planning", "coding", "testing", "review", "docs", "research"] + profiles.flatMap { $0["skills"].strings }).filter { seen.insert($0).inserted }
        let projects = Set(profiles.flatMap { $0["projects"].strings } + jobs.compactMap { $0.request?.project }.filter { !$0.isEmpty })
        return (skills, projects.sorted())
    }
}

extension JSON {
    var strings: [String] { array.compactMap(\.string) }
    /// Reads and writes one field of an object. Writing nil removes the field, as `undefined` does in the Windows pages.
    subscript(field key: String) -> JSON? {
        get { object[key] }
        set { var all = object; all[key] = newValue; self = .object(all) }
    }
}

extension Binding where Value == JSON {
    /// A text field. With `emptyIsNull` the service gets null for an empty box.
    func text(_ key: String, emptyIsNull: Bool = false) -> Binding<String> {
        Binding<String>(get: { wrappedValue[key].string ?? "" }, set: { wrappedValue[field: key] = emptyIsNull && $0.isEmpty ? .null : .string($0) })
    }
    func flag(_ key: String) -> Binding<Bool> { Binding<Bool>(get: { wrappedValue[key].bool == true }, set: { wrappedValue[field: key] = .bool($0) }) }
    /// A number box. Empty is null when `optional`, otherwise zero.
    func number(_ key: String, optional: Bool = false) -> Binding<String> {
        Binding<String>(get: { wrappedValue[key].int.map(String.init) ?? "" }, set: {
            let digits = $0.filter(\.isNumber)
            wrappedValue[field: key] = digits.isEmpty ? (optional ? .null : 0) : .init(Int(digits.prefix(12)) ?? 0)
        })
    }
    /// A list typed with commas. Empty parts stay while typing and go before saving.
    func commas(_ key: String) -> Binding<String> {
        Binding<String>(get: { wrappedValue[key].strings.joined(separator: ",") }, set: { wrappedValue[field: key] = .init($0.components(separatedBy: ",")) })
    }
    func list(_ key: String) -> Binding<[String]> { Binding<[String]>(get: { wrappedValue[key].strings }, set: { wrappedValue[field: key] = .init($0) }) }
}
