import Foundation

// Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases in
// Tests/RolloutLabTests/Fixtures/sdk_cases.json are generated from core and must keep passing.
//
// Flags are evaluated as parsed JSON (the `/sdk/v1/flags` payload) rather than typed models, so malformed configs
// behave exactly as they do in core instead of failing to decode. `nil` stands for JS `undefined`.

private struct Malformed: Error {}

private func attr(_ ctx: EvalContext, _ path: String) -> JSONValue? {
    if let v = ctx[path] { return v }
    // dotted paths: "account.plan"
    var cur: JSONValue = .object(JSONObject(ctx))
    for part in path.split(separator: ".", omittingEmptySubsequences: false).map(String.init) {
        switch cur {
        case .object(let o):
            guard let next = o[part] else { return nil }
            cur = next
        case .array(let a):
            if part == "length" {
                cur = .number(Double(a.count))
            } else if let i = Int(part), i >= 0, String(i) == part, i < a.count {
                cur = a[i]
            } else {
                return nil
            }
        default:
            return nil
        }
    }
    return cur
}

private let semverPattern = try! NSRegularExpression(pattern: #"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?"#)

private func parseSemver(_ v: JSONValue?) -> [Double]? {
    guard case .string(let raw)? = v else { return nil }
    let s = JS.trim(raw)
    guard let m = semverPattern.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
    return (1...3).map { i in
        guard let r = Range(m.range(at: i), in: s) else { return 0 }
        return Double(s[r]) ?? .infinity
    }
}

private func cmpSemver(_ a: [Double], _ b: [Double]) -> Double {
    for i in 0..<3 where a[i] != b[i] { return a[i] - b[i] }
    return 0
}

private func looseIn(_ actual: JSONValue?, _ expected: JSONValue?) -> Bool {
    JS.strictEquals(actual, expected) || JS.same(JS.string(actual), JS.string(expected))
}

private final class RegexCache: @unchecked Sendable {
    private let lock = NSLock()
    private var cache: [String: NSRegularExpression?] = [:]

    func regex(_ pattern: String) -> NSRegularExpression? {
        lock.lock()
        defer { lock.unlock() }
        if let hit = cache[pattern] { return hit }
        let r = try? NSRegularExpression(pattern: pattern)
        if cache.count > 500 { cache.removeAll() }
        cache[pattern] = r
        return r
    }
}

private let regexes = RegexCache()

private func matchOne(_ op: String?, _ actual: JSONValue?, _ expected: JSONValue?) -> Bool {
    switch op {
    case "in": return looseIn(actual, expected)
    case "notIn": return !looseIn(actual, expected)
    case "contains":
        guard case .string(let s)? = actual else { return false }
        return JS.includes(s, JS.string(expected))
    case "startsWith":
        guard case .string(let s)? = actual else { return false }
        return JS.hasPrefix(s, JS.string(expected))
    case "endsWith":
        guard case .string(let s)? = actual else { return false }
        return JS.hasSuffix(s, JS.string(expected))
    case "matches":
        guard case .string(let s)? = actual, let re = regexes.regex(JS.string(expected)) else { return false }
        return re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    case "lt": return JS.number(actual) < JS.number(expected)
    case "lte": return JS.number(actual) <= JS.number(expected)
    case "gt": return JS.number(actual) > JS.number(expected)
    case "gte": return JS.number(actual) >= JS.number(expected)
    case "semverEq", "semverLt", "semverGt":
        guard let a = parseSemver(actual), let b = parseSemver(expected) else { return false }
        let c = cmpSemver(a, b)
        return op == "semverEq" ? c == 0 : op == "semverLt" ? c < 0 : c > 0
    case "exists":
        guard let actual else { return false }
        return !actual.isNull
    default:
        return false
    }
}

private func list(_ v: JSONValue?) throws -> [JSONValue] {
    guard case .array(let a)? = v else { throw Malformed() }
    return a
}

private func clauseMatches(_ clause: JSONValue, _ ctx: EvalContext) throws -> Bool {
    guard case .object(let c) = clause else { throw Malformed() }
    let op = c["op"]?.stringValue
    let actual = attr(ctx, JS.string(c["attribute"]))
    var result: Bool
    if op == "exists" {
        result = matchOne("exists", actual, nil)
    } else if actual == nil {
        result = op == "notIn"
    } else if op == "notIn" {
        let values = actual?.arrayValue ?? [actual!]
        let expected = try list(c["values"])
        result = values.allSatisfy { a in expected.allSatisfy { matchOne("notIn", a, $0) } }
    } else {
        // arrays in context match if any element matches any value
        let values = actual?.arrayValue ?? [actual!]
        let expected = try list(c["values"])
        result = values.contains { a in expected.contains { matchOne(op, a, $0) } }
    }
    return JS.truthy(c["negate"]) ? !result : result
}

private func resolveServe(_ serve: JSONValue?, _ flag: JSONObject, _ ctx: EvalContext) throws -> (
    variation: JSONValue?, inRollout: Bool
) {
    guard case .object(let s)? = serve else { throw Malformed() }
    if s.contains("variation") { return (s["variation"], false) }
    let rollout = try list(s["rollout"])
    let total = rollout.reduce(0.0) { $0 + JS.max0($1["weight"]) }
    guard total > 0 else { return (nil, false) }
    let by = s["bucketBy"].flatMap { $0.isNull ? nil : $0 } ?? "key"
    let bv = attr(ctx, JS.string(by))
    let bucketValue = bv == nil || bv!.isNull ? JS.string(attr(ctx, "key")) : JS.string(bv)
    let seed = [s["seed"], flag["salt"], flag["key"]].first { $0 != nil && !$0!.isNull } ?? nil
    let b = bucket(seed: JS.string(seed), value: bucketValue) * total
    var acc = 0.0
    for w in rollout {
        acc += JS.max0(w["weight"])
        if b < acc { return (w["variation"], true) }
    }
    guard let last = rollout.last else { throw Malformed() }
    return (last["variation"], true)
}

private func version(_ flag: JSONObject) -> Int? { flag["config"]?["version"]?.intValue }

private func result(_ flag: JSONObject, _ variationKey: JSONValue?, _ reason: EvalReason, _ fallback: JSONValue) throws
    -> EvalResult
{
    let key = JS.string(flag["key"])
    for v in try list(flag["variations"]) {
        let vk = v["key"]
        if JS.strictEquals(vk, variationKey) {
            // A variation with no `value` serves undefined in JS, which JSON turns into null.
            return EvalResult(
                flagKey: key, value: v["value"] ?? .null, variation: vk?.stringValue ?? JS.string(vk), reason: reason,
                version: version(flag))
        }
    }
    return EvalResult(flagKey: key, value: fallback, variation: nil, reason: .error(.malformedFlag), version: version(flag))
}

/// JS `Object.entries` order: integer-like keys ascending first, then insertion order.
private func entries(_ o: JSONObject) -> [(key: String, value: JSONValue)] {
    var ints: [(UInt32, String, JSONValue)] = []
    var rest: [(key: String, value: JSONValue)] = []
    for (k, v) in o {
        if let i = UInt32(k), i < UInt32.max, String(i) == k {
            ints.append((i, k, v))
        } else {
            rest.append((k, v))
        }
    }
    return ints.sorted { $0.0 < $1.0 }.map { ($0.1, $0.2) } + rest
}

/// Evaluates one flag (a parsed `FlagSnapshot` from `/sdk/v1/flags`) for one context.
///
/// Pure and synchronous. Never throws: a flag that can't be evaluated returns `fallback` with an `ERROR` /
/// `MALFORMED_FLAG` reason, and a missing flag returns it with `FLAG_NOT_FOUND`.
public func evaluate(_ flag: JSONValue?, context ctx: EvalContext, fallback: JSONValue = .null) -> EvalResult {
    guard let flag, !flag.isNull else {
        return EvalResult(flagKey: "", value: fallback, variation: nil, reason: .error(.flagNotFound))
    }
    guard case .object(let f) = flag else {
        return EvalResult(flagKey: "", value: fallback, variation: nil, reason: .error(.malformedFlag))
    }
    do {
        guard case .object(let cfg)? = f["config"] else { throw Malformed() }
        if !JS.truthy(cfg["enabled"]) { return try result(f, cfg["offVariation"], EvalReason(.off), fallback) }

        if let targets = cfg["targets"], !targets.isNull {
            guard case .object(let t) = targets else { throw Malformed() }
            let key = attr(ctx, "key")
            for (variation, keys) in entries(t) {
                if try list(keys).contains(where: { JS.strictEquals($0, key) }) {
                    return try result(f, .string(variation), EvalReason(.targetMatch), fallback)
                }
            }
        }

        if let rules = cfg["rules"], !rules.isNull {
            for rule in try list(rules) {
                guard case .object(let r) = rule else { throw Malformed() }
                if try list(r["clauses"]).allSatisfy({ try clauseMatches($0, ctx) }) {
                    let s = try resolveServe(r["serve"], f, ctx)
                    let id = r["id"].flatMap { $0.isNull ? nil : JS.string($0) }
                    return try result(f, s.variation, EvalReason(.ruleMatch, ruleId: id, inRollout: s.inRollout), fallback)
                }
            }
        }

        let s = try resolveServe(cfg["fallthrough"], f, ctx)
        return try result(f, s.variation, EvalReason(.fallthrough, inRollout: s.inRollout), fallback)
    } catch {
        return EvalResult(
            flagKey: f["key"]?.stringValue ?? "", value: fallback, variation: nil, reason: .error(.malformedFlag))
    }
}
