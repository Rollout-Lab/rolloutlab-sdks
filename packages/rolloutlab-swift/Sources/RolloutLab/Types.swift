/// The thing being evaluated: a user, device, account or request.
///
/// `key` is required and is what percentage rollouts bucket on by default. Any other attribute (`plan`, `country`,
/// `appVersion`, nested objects for dotted paths such as `account.plan`) can be used in targeting rules.
///
/// ```swift
/// let context: EvalContext = ["key": .string(user.id), "plan": "pro", "account": ["id": "acct-221"]]
/// ```
public typealias EvalContext = [String: JSONValue]

/// Why a flag returned the value it did.
public enum EvalReasonKind: String, Sendable, Codable {
    case off = "OFF"
    case targetMatch = "TARGET_MATCH"
    case ruleMatch = "RULE_MATCH"
    case `fallthrough` = "FALLTHROUGH"
    case error = "ERROR"
}

/// What went wrong when the reason is `.error`.
public enum EvalErrorKind: String, Sendable, Codable {
    case flagNotFound = "FLAG_NOT_FOUND"
    case malformedFlag = "MALFORMED_FLAG"
    case wrongType = "WRONG_TYPE"
}

/// The reason part of an `EvalResult`.
public struct EvalReason: Sendable, Hashable {
    public var kind: EvalReasonKind
    /// The matching rule's id, for `.ruleMatch`.
    public var ruleId: String?
    /// True when the value came from a percentage rollout (eligible for experiments).
    public var inRollout: Bool?
    public var errorKind: EvalErrorKind?

    public init(_ kind: EvalReasonKind, ruleId: String? = nil, inRollout: Bool? = nil, errorKind: EvalErrorKind? = nil) {
        self.kind = kind
        self.ruleId = ruleId
        self.inRollout = inRollout
        self.errorKind = errorKind
    }

    public static func error(_ kind: EvalErrorKind) -> EvalReason { EvalReason(.error, errorKind: kind) }

    /// The reason as the API and other SDKs write it.
    public var json: JSONValue {
        var o: JSONObject = ["kind": .string(kind.rawValue)]
        if let ruleId { o["ruleId"] = .string(ruleId) }
        if let inRollout { o["inRollout"] = .bool(inRollout) }
        if let errorKind { o["errorKind"] = .string(errorKind.rawValue) }
        return .object(o)
    }

    init(json: JSONValue?) {
        guard let json, let kind = json["kind"]?.stringValue.flatMap(EvalReasonKind.init(rawValue:)) else {
            self = .error(.malformedFlag)
            return
        }
        self.init(
            kind, ruleId: json["ruleId"]?.stringValue, inRollout: json["inRollout"]?.boolValue,
            errorKind: json["errorKind"]?.stringValue.flatMap(EvalErrorKind.init(rawValue:)))
    }
}

/// A flag's value for one context, with the variation and the reason.
public struct EvalResult: Sendable, Hashable {
    public var flagKey: String
    /// The served value.
    public var value: JSONValue
    /// The served variation's key, or nil when the fallback was returned.
    public var variation: String?
    public var reason: EvalReason
    /// The flag config version this result came from, when known.
    public var version: Int?

    public init(flagKey: String, value: JSONValue, variation: String?, reason: EvalReason, version: Int? = nil) {
        self.flagKey = flagKey
        self.value = value
        self.variation = variation
        self.reason = reason
        self.version = version
    }

    init(key: String, json: JSONValue) {
        self.init(
            flagKey: json["flagKey"]?.stringValue ?? key,
            value: json["value"] ?? .null,
            variation: json["variation"]?.stringValue,
            reason: EvalReason(json: json["reason"]),
            version: json["version"]?.intValue)
    }

    var json: JSONValue {
        var o: JSONObject = [
            "flagKey": .string(flagKey), "value": value, "variation": variation.map(JSONValue.string) ?? .null,
            "reason": reason.json,
        ]
        if let version { o["version"] = .number(Double(version)) }
        return .object(o)
    }
}
