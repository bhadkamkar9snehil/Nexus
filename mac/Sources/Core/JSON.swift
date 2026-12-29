// Any JSON value: for request bodies, and for answers whose shape is not worth a type.
import Foundation

enum JSON: Codable, Hashable, Sendable {
    case null, bool(Bool), number(Double), string(String), array([JSON]), object([String: JSON])

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let read = try? value.decode(Bool.self) { self = .bool(read) }
        else if let read = try? value.decode(Double.self) { self = .number(read) }
        else if let read = try? value.decode(String.self) { self = .string(read) }
        else if let read = try? value.decode([JSON].self) { self = .array(read) }
        else { self = .object(try value.decode([String: JSON].self)) }
    }
    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let item): try value.encode(item)
        case .number(let item): if let whole = Int64(exactly: item) { try value.encode(whole) } else { try value.encode(item) }
        case .string(let item): try value.encode(item)
        case .array(let item): try value.encode(item)
        case .object(let item): try value.encode(item)
        }
    }

    subscript(key: String) -> JSON { if case .object(let item) = self { item[key] ?? .null } else { .null } }
    var string: String? { if case .string(let item) = self { item } else { nil } }
    var number: Double? { if case .number(let item) = self { item } else { nil } }
    var int: Int? { number.flatMap { Int(exactly: $0.rounded()) } }
    var bool: Bool? { if case .bool(let item) = self { item } else { nil } }
    var array: [JSON] { if case .array(let item) = self { item } else { [] } }
    var object: [String: JSON] { if case .object(let item) = self { item } else { [:] } }
    var isNull: Bool { self == .null }
    /// Reads this value as a type.
    func decoded<Value: Decodable>(as type: Value.Type = Value.self) throws -> Value { try JSONDecoder().decode(type, from: JSONEncoder().encode(self)) }
    init(parsing text: String) throws { self = try JSONDecoder().decode(JSON.self, from: Data(text.utf8)) }
}
extension JSON: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral {
    init(stringLiteral value: String) { self = .string(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(integerLiteral value: Int) { self = .number(Double(value)) }
    init(floatLiteral value: Double) { self = .number(value) }
    init(arrayLiteral elements: JSON...) { self = .array(elements) }
    init(dictionaryLiteral elements: (String, JSON)...) { self = .object(Dictionary(elements) { $1 }) }
    init(nilLiteral: ()) { self = .null }
    init(_ value: String?) { self = value.map(JSON.string) ?? .null }
    init(_ value: Bool) { self = .bool(value) }
    init(_ value: Int) { self = .number(Double(value)) }
    init(_ value: [String]) { self = .array(value.map(JSON.string)) }
}
