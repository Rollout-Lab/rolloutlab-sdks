import Foundation

/// JavaScript value semantics that evaluation depends on.
///
/// Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Its operators use JS coercions such as
/// `String(x)` and `Number(x)`, so this file reproduces them for JSON values. Every SDK must give the same answer as
/// core. `nil` stands for JS `undefined` (an absent attribute), which differs from JSON `null`.
enum JS {
    /// JS `String(value)`.
    static func string(_ value: JSONValue?) -> String {
        guard let value else { return "undefined" }
        switch value {
        case .null: return "null"
        case .string(let s): return s
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return numberToString(n)
        case .array(let a): return a.map { $0.isNull ? "" : string($0) }.joined(separator: ",")
        case .object: return "[object Object]"
        }
    }

    /// JS `Number.prototype.toString()`: shortest round-trip digits, with the fixed/exponential switch at 1e21 and
    /// 1e-7 that JS uses.
    static func numberToString(_ d: Double) -> String {
        if d.isNaN { return "NaN" }
        if d.isInfinite { return d > 0 ? "Infinity" : "-Infinity" }
        if d == 0 { return "0" }
        let negative = d < 0
        // Swift's description is the shortest digits that round-trip, like JS; only the layout differs.
        var s = "\(abs(d))"
        var exp = 0
        if let e = s.firstIndex(where: { $0 == "e" || $0 == "E" }) {
            exp = Int(s[s.index(after: e)...].replacingOccurrences(of: "+", with: "")) ?? 0
            s = String(s[..<e])
        }
        var intPart = s
        var frac = ""
        if let dot = s.firstIndex(of: ".") {
            intPart = String(s[..<dot])
            frac = String(s[s.index(after: dot)...])
        }
        var digits = intPart + frac
        var n = intPart.count + exp
        let lead = digits.prefix(while: { $0 == "0" }).count
        digits.removeFirst(lead)
        n -= lead
        while digits.last == "0" { digits.removeLast() }
        if digits.isEmpty { return "0" }
        let k = digits.count
        let out: String
        if k <= n && n <= 21 {
            out = digits + String(repeating: "0", count: n - k)
        } else if 0 < n && n <= 21 {
            out = String(digits.prefix(n)) + "." + String(digits.dropFirst(n))
        } else if -6 < n && n <= 0 {
            out = "0." + String(repeating: "0", count: -n) + digits
        } else {
            let e1 = n - 1
            let sign = e1 < 0 ? "-" : "+"
            out = k == 1 ? "\(digits)e\(sign)\(abs(e1))" : "\(digits.prefix(1)).\(digits.dropFirst())e\(sign)\(abs(e1))"
        }
        return negative ? "-" + out : out
    }

    /// JS `Number(value)`.
    static func number(_ value: JSONValue?) -> Double {
        guard let value else { return .nan }
        switch value {
        case .null: return 0
        case .bool(let b): return b ? 1 : 0
        case .number(let n): return n
        case .string(let s): return number(fromString: s)
        case .array: return number(fromString: string(value))
        case .object: return .nan
        }
    }

    private static let decimal = try! NSRegularExpression(pattern: #"^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$"#)
    private static let radix = try! NSRegularExpression(pattern: #"^0([xXoObB])([0-9a-fA-F]+)$"#)

    private static func number(fromString raw: String) -> Double {
        let s = trim(raw)
        if s.isEmpty { return 0 }
        let range = NSRange(s.startIndex..., in: s)
        if decimal.firstMatch(in: s, range: range) != nil {
            if s.hasSuffix("Infinity") { return s.hasPrefix("-") ? -.infinity : .infinity }
            var t = s
            if t.hasPrefix("+") { t.removeFirst() }
            // Swift's Double() rejects "1." and ".5" on some platforms; give it a digit on each side.
            if t.hasSuffix(".") { t += "0" }
            t = t.replacingOccurrences(of: "-.", with: "-0.")
            if t.hasPrefix(".") { t = "0" + t }
            t = t.replacingOccurrences(of: ".e", with: ".0e").replacingOccurrences(of: ".E", with: ".0E")
            return Double(t) ?? .nan
        }
        if let m = radix.firstMatch(in: s, range: range),
            let kind = Range(m.range(at: 1), in: s), let body = Range(m.range(at: 2), in: s)
        {
            let base: Int
            switch s[kind].lowercased() {
            case "x": base = 16
            case "o": base = 8
            default: base = 2
            }
            var acc = 0.0
            for c in s[body] {
                guard let digit = c.hexDigitValue, digit < base else { return .nan }
                acc = acc * Double(base) + Double(digit)
            }
            return acc
        }
        return .nan
    }

    /// JS `String.prototype.trim` (whitespace and line terminators).
    static func trim(_ s: String) -> String {
        let ws: Set<Unicode.Scalar> = [
            "\u{09}", "\u{0A}", "\u{0B}", "\u{0C}", "\u{0D}", "\u{20}", "\u{A0}", "\u{1680}", "\u{2028}", "\u{2029}",
            "\u{202F}", "\u{205F}", "\u{3000}", "\u{FEFF}",
        ]
        let isWS: (Unicode.Scalar) -> Bool = { ws.contains($0) || (0x2000...0x200A).contains($0.value) }
        let scalars = s.unicodeScalars
        guard let first = scalars.firstIndex(where: { !isWS($0) }) else { return "" }
        let last = scalars.lastIndex(where: { !isWS($0) })!
        return String(scalars[first...last])
    }

    /// JS `typeof` for JSON values.
    static func typeOf(_ value: JSONValue?) -> String {
        guard let value else { return "undefined" }
        switch value {
        case .bool: return "boolean"
        case .number: return "number"
        case .string: return "string"
        default: return "object"
        }
    }

    /// JS truthiness.
    static func truthy(_ value: JSONValue?) -> Bool {
        guard let value else { return false }
        switch value {
        case .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        default: return true
        }
    }

    /// JS `===`. Strings compare by UTF-16 code units (Swift's `==` would treat "é" and "e\u{301}" as equal).
    /// Objects and arrays only equal themselves in JS; parsed JSON never shares them, so they never match.
    static func strictEquals(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case (.null?, .null?): return true
        case (.number(let x)?, .number(let y)?): return x == y
        case (.string(let x)?, .string(let y)?): return same(x, y)
        case (.bool(let x)?, .bool(let y)?): return x == y
        default: return false
        }
    }

    /// String equality by UTF-16 code units, as JS compares strings.
    static func same(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }

    static func hasPrefix(_ s: String, _ p: String) -> Bool { s.utf16.starts(with: p.utf16) }

    static func hasSuffix(_ s: String, _ p: String) -> Bool { s.utf16.reversed().starts(with: p.utf16.reversed()) }

    static func includes(_ s: String, _ p: String) -> Bool {
        let h = Array(s.utf16), n = Array(p.utf16)
        if n.isEmpty { return true }
        if n.count > h.count { return false }
        for i in 0...(h.count - n.count) where h[i] == n[0] {
            if Array(h[i..<i + n.count]) == n { return true }
        }
        return false
    }

    /// `Math.max(0, Number(x))`, keeping NaN.
    static func max0(_ x: JSONValue?) -> Double {
        let n = number(x)
        if n.isNaN { return n }
        return n > 0 ? n : 0
    }
}
