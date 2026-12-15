import Foundation

/// A JSON value: what a flag serves and what a context attribute holds.
///
/// Write contexts and fallbacks with literals:
///
/// ```swift
/// let context: EvalContext = ["key": "user-1", "plan": "pro", "account": ["id": "acct-221"]]
/// ```
///
/// Objects keep their key order, because evaluation visits individual targets in the order the API sends them.
public enum JSONValue: Sendable, Hashable {
    case null
    case bool(Bool)
    /// JSON has one number type, so every number is a `Double` (as in JavaScript).
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object(JSONObject)

    /// The value as a `Bool`, if it is one.
    public var boolValue: Bool? { if case .bool(let b) = self { return b } else { return nil } }
    /// The value as a `String`, if it is one.
    public var stringValue: String? { if case .string(let s) = self { return s } else { return nil } }
    /// The value as a `Double`, if it is a number.
    public var doubleValue: Double? { if case .number(let n) = self { return n } else { return nil } }
    /// The value as an `Int`, if it is a whole number that fits.
    public var intValue: Int? {
        guard case .number(let n) = self, n.rounded() == n, abs(n) < 9.2e18 else { return nil }
        return Int(n)
    }
    /// The elements, if the value is an array.
    public var arrayValue: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
    /// The members, if the value is an object.
    public var objectValue: JSONObject? { if case .object(let o) = self { return o } else { return nil } }
    /// True for `null`.
    public var isNull: Bool { if case .null = self { return true } else { return false } }

    /// A member of an object (nil if absent or not an object).
    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    /// An element of an array (nil if out of range or not an array).
    public subscript(index: Int) -> JSONValue? {
        if case .array(let a) = self, a.indices.contains(index) { return a[index] }
        return nil
    }
}

/// A JSON object that remembers the order of its keys.
public struct JSONObject: Sendable, Hashable, Sequence, ExpressibleByDictionaryLiteral {
    public private(set) var keys: [String] = []
    private var storage: [String: JSONValue] = [:]

    public init() {}

    public init(dictionaryLiteral elements: (String, JSONValue)...) {
        for (k, v) in elements { self[k] = v }
    }

    public init(_ dictionary: [String: JSONValue]) {
        for k in dictionary.keys.sorted() { self[k] = dictionary[k] }
    }

    public subscript(key: String) -> JSONValue? {
        get { storage[key] }
        set {
            if let newValue {
                if storage.updateValue(newValue, forKey: key) == nil { keys.append(key) }
            } else if storage.removeValue(forKey: key) != nil {
                keys.removeAll { $0 == key }
            }
        }
    }

    public var count: Int { keys.count }
    public var isEmpty: Bool { keys.isEmpty }
    public func contains(_ key: String) -> Bool { storage[key] != nil }

    /// The members as an unordered dictionary.
    public var dictionary: [String: JSONValue] { storage }

    public func makeIterator() -> AnyIterator<(key: String, value: JSONValue)> {
        var i = 0
        return AnyIterator {
            guard i < keys.count else { return nil }
            defer { i += 1 }
            return (keys[i], storage[keys[i]]!)
        }
    }

    // Equal when they hold the same members, in any order (like a JSON comparison).
    public static func == (a: JSONObject, b: JSONObject) -> Bool { a.storage == b.storage }
    public func hash(into hasher: inout Hasher) { hasher.combine(storage) }
}

extension JSONValue: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByFloatLiteral, ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
    public init(nilLiteral: ()) { self = .null }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(stringLiteral value: String) { self = .string(value) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) {
        var o = JSONObject()
        for (k, v) in elements { o[k] = v }
        self = .object(o)
    }
}

extension JSONValue: CustomStringConvertible {
    /// Strings print as themselves; everything else prints as JSON (`true`, `49`, `{"a":1}`).
    public var description: String {
        if case .string(let s) = self { return s }
        return JSON.encode(self)
    }
}

extension JSONValue: Codable {
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([JSONValue].self) {
            self = .array(a)
        } else {
            self = .object(JSONObject(try c.decode([String: JSONValue].self)))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o.dictionary)
        }
    }
}

/// A small JSON reader and writer that keeps object key order (Foundation's doesn't).
public enum JSON {
    public struct ParseError: Error, CustomStringConvertible {
        public let description: String
    }

    /// Parses JSON text.
    public static func parse(_ text: String) throws -> JSONValue {
        var p = Parser(Array(text.utf16))
        p.skipSpace()
        let v = try p.value(depth: 0)
        p.skipSpace()
        guard p.i == p.s.count else { throw ParseError(description: "unexpected data after JSON value") }
        return v
    }

    /// Parses JSON bytes (UTF-8).
    public static func parse(_ data: Data) throws -> JSONValue {
        guard let text = String(data: data, encoding: .utf8) else { throw ParseError(description: "not UTF-8") }
        return try parse(text)
    }

    /// Writes compact JSON. Numbers are written the way JavaScript writes them (`49`, not `49.0`).
    public static func encode(_ value: JSONValue) -> String {
        var out = ""
        write(value, to: &out)
        return out
    }

    private static func write(_ value: JSONValue, to out: inout String) {
        switch value {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let n): out += n.isFinite ? JS.numberToString(n) : "null"
        case .string(let s): writeString(s, to: &out)
        case .array(let a):
            out += "["
            for (i, e) in a.enumerated() {
                if i > 0 { out += "," }
                write(e, to: &out)
            }
            out += "]"
        case .object(let o):
            out += "{"
            for (i, (k, v)) in o.enumerated() {
                if i > 0 { out += "," }
                writeString(k, to: &out)
                out += ":"
                write(v, to: &out)
            }
            out += "}"
        }
    }

    private static func writeString(_ s: String, to out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            default:
                if u.value < 0x20 {
                    out += "\\u" + String(format: "%04x", u.value)
                } else {
                    out.unicodeScalars.append(u)
                }
            }
        }
        out += "\""
    }

    private struct Parser {
        let s: [UInt16]
        var i = 0
        init(_ s: [UInt16]) { self.s = s }

        func fail(_ m: String) -> ParseError { ParseError(description: "\(m) at offset \(i)") }

        mutating func skipSpace() {
            while i < s.count, s[i] == 0x20 || s[i] == 0x0A || s[i] == 0x0D || s[i] == 0x09 { i += 1 }
        }

        mutating func literal(_ word: String) -> Bool {
            let w = Array(word.utf16)
            guard i + w.count <= s.count, Array(s[i..<i + w.count]) == w else { return false }
            i += w.count
            return true
        }

        mutating func value(depth: Int) throws -> JSONValue {
            guard depth < 512 else { throw fail("JSON nested too deeply") }
            guard i < s.count else { throw fail("unexpected end of JSON") }
            switch s[i] {
            case 0x7B: // {
                i += 1
                var o = JSONObject()
                skipSpace()
                if i < s.count, s[i] == 0x7D { i += 1; return .object(o) }
                while true {
                    skipSpace()
                    guard i < s.count, s[i] == 0x22 else { throw fail("expected a string key") }
                    let k = try string()
                    skipSpace()
                    guard i < s.count, s[i] == 0x3A else { throw fail("expected ':'") }
                    i += 1
                    skipSpace()
                    o[k] = try value(depth: depth + 1)
                    skipSpace()
                    guard i < s.count else { throw fail("unexpected end of JSON") }
                    if s[i] == 0x2C { i += 1; continue }
                    if s[i] == 0x7D { i += 1; return .object(o) }
                    throw fail("expected ',' or '}'")
                }
            case 0x5B: // [
                i += 1
                var a: [JSONValue] = []
                skipSpace()
                if i < s.count, s[i] == 0x5D { i += 1; return .array(a) }
                while true {
                    skipSpace()
                    a.append(try value(depth: depth + 1))
                    skipSpace()
                    guard i < s.count else { throw fail("unexpected end of JSON") }
                    if s[i] == 0x2C { i += 1; continue }
                    if s[i] == 0x5D { i += 1; return .array(a) }
                    throw fail("expected ',' or ']'")
                }
            case 0x22: return .string(try string())
            case 0x74: if literal("true") { return .bool(true) }
            case 0x66: if literal("false") { return .bool(false) }
            case 0x6E: if literal("null") { return .null }
            default:
                return .number(try number())
            }
            throw fail("unexpected token")
        }

        mutating func string() throws -> String {
            i += 1 // opening quote
            var units: [UInt16] = []
            while true {
                guard i < s.count else { throw fail("unterminated string") }
                let c = s[i]
                i += 1
                if c == 0x22 { break }
                if c == 0x5C {
                    guard i < s.count else { throw fail("unterminated string") }
                    let e = s[i]
                    i += 1
                    switch e {
                    case 0x22, 0x5C, 0x2F: units.append(e)
                    case 0x62: units.append(0x08)
                    case 0x66: units.append(0x0C)
                    case 0x6E: units.append(0x0A)
                    case 0x72: units.append(0x0D)
                    case 0x74: units.append(0x09)
                    case 0x75:
                        guard i + 4 <= s.count,
                            let u = UInt16(String(decoding: s[i..<i + 4], as: UTF16.self), radix: 16)
                        else { throw fail("bad \\u escape") }
                        units.append(u)
                        i += 4
                    default: throw fail("bad escape")
                    }
                } else {
                    guard c >= 0x20 else { throw fail("control character in string") }
                    units.append(c)
                }
            }
            // Lone surrogates can't live in a Swift String; they become U+FFFD.
            return String(decoding: units, as: UTF16.self)
        }

        mutating func number() throws -> Double {
            let start = i
            func digits() { while i < s.count, s[i] >= 0x30, s[i] <= 0x39 { i += 1 } }
            if i < s.count, s[i] == 0x2D { i += 1 }
            let intStart = i
            digits()
            guard i > intStart else { throw fail("unexpected token") }
            if i < s.count, s[i] == 0x2E {
                i += 1
                let f = i
                digits()
                guard i > f else { throw fail("bad number") }
            }
            if i < s.count, s[i] == 0x65 || s[i] == 0x45 {
                i += 1
                if i < s.count, s[i] == 0x2B || s[i] == 0x2D { i += 1 }
                let e = i
                digits()
                guard i > e else { throw fail("bad number") }
            }
            guard let d = Double(String(decoding: s[start..<i], as: UTF16.self)) else { throw fail("bad number") }
            return d
        }
    }
}
