use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::js;

/// The thing being evaluated: a user, device, account or request.
///
/// `key` is required and is what percentage rollouts bucket on by default. Any other attribute (`plan`,
/// `country`, `appVersion`, nested objects for dotted paths such as `account.plan`) can be used in
/// targeting rules.
///
/// ```
/// use rolloutlab::Context;
/// use serde_json::json;
///
/// let ctx = Context::new("user-ben").with("plan", "pro").with("account", json!({ "id": "acct-221" }));
/// assert_eq!(ctx.key(), "user-ben");
///
/// // Or from any JSON object:
/// let same = Context::try_from(json!({ "key": "user-ben", "plan": "pro" })).unwrap();
/// ```
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Context(Map<String, Value>);

impl Context {
    /// A context with just a `key`.
    pub fn new(key: impl Into<String>) -> Self {
        let mut m = Map::new();
        m.insert("key".into(), Value::String(key.into()));
        Context(m)
    }

    /// Adds or replaces an attribute, builder style.
    #[must_use]
    pub fn with(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.0.insert(name.into(), value.into());
        self
    }

    /// Adds or replaces an attribute.
    pub fn set(&mut self, name: impl Into<String>, value: impl Into<Value>) -> &mut Self {
        self.0.insert(name.into(), value.into());
        self
    }

    /// The context key as a string (`"undefined"` if it has none, like the JS SDK).
    pub fn key(&self) -> String {
        js::to_string(self.0.get("key"))
    }

    /// One attribute, if set.
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name)
    }

    /// All attributes.
    pub fn as_map(&self) -> &Map<String, Value> {
        &self.0
    }

    /// All attributes, by value.
    pub fn into_map(self) -> Map<String, Value> {
        self.0
    }
}

impl From<Map<String, Value>> for Context {
    fn from(m: Map<String, Value>) -> Self {
        Context(m)
    }
}

impl TryFrom<Value> for Context {
    type Error = Value;
    /// Succeeds for JSON objects; gives the value back otherwise.
    fn try_from(v: Value) -> Result<Self, Value> {
        match v {
            Value::Object(m) => Ok(Context(m)),
            other => Err(other),
        }
    }
}

/// Why a flag returned the value it did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReasonKind {
    /// The flag is turned off in this environment, so it serves its off variation.
    Off,
    /// The context key is listed in the flag's individual targets.
    TargetMatch,
    /// A targeting rule matched.
    RuleMatch,
    /// No target or rule matched, so the default ("fallthrough") was served.
    Fallthrough,
    /// Something went wrong and the fallback was served. See [`Reason::error_kind`].
    Error,
}

impl ReasonKind {
    /// The name used on the wire and in other SDKs, e.g. `RULE_MATCH`.
    pub fn as_str(self) -> &'static str {
        match self {
            ReasonKind::Off => "OFF",
            ReasonKind::TargetMatch => "TARGET_MATCH",
            ReasonKind::RuleMatch => "RULE_MATCH",
            ReasonKind::Fallthrough => "FALLTHROUGH",
            ReasonKind::Error => "ERROR",
        }
    }

    fn parse(s: Option<&str>) -> ReasonKind {
        match s {
            Some("OFF") => ReasonKind::Off,
            Some("TARGET_MATCH") => ReasonKind::TargetMatch,
            Some("RULE_MATCH") => ReasonKind::RuleMatch,
            Some("FALLTHROUGH") => ReasonKind::Fallthrough,
            _ => ReasonKind::Error,
        }
    }
}

impl std::fmt::Display for ReasonKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// What went wrong when [`Reason::kind`] is [`ReasonKind::Error`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorKind {
    /// No flag with that key (or flags haven't loaded yet).
    FlagNotFound,
    /// The flag's config can't be evaluated, or there was no context to evaluate it for.
    MalformedFlag,
    /// The flag served a value of a different type than the fallback.
    WrongType,
}

impl ErrorKind {
    fn parse(s: Option<&str>) -> Option<ErrorKind> {
        match s {
            Some("FLAG_NOT_FOUND") => Some(ErrorKind::FlagNotFound),
            Some("MALFORMED_FLAG") => Some(ErrorKind::MalformedFlag),
            Some("WRONG_TYPE") => Some(ErrorKind::WrongType),
            _ => None,
        }
    }
}

/// The reason part of an [`EvalResult`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    pub kind: ReasonKind,
    /// The matching rule's id, for [`ReasonKind::RuleMatch`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    /// True when the value came from a percentage rollout (eligible for experiments).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_rollout: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<ErrorKind>,
}

impl Reason {
    pub(crate) fn new(kind: ReasonKind) -> Self {
        Reason {
            kind,
            rule_id: None,
            in_rollout: None,
            error_kind: None,
        }
    }

    pub(crate) fn error(kind: ErrorKind) -> Self {
        Reason {
            kind: ReasonKind::Error,
            rule_id: None,
            in_rollout: None,
            error_kind: Some(kind),
        }
    }

    /// True for [`ReasonKind::Error`].
    pub fn is_error(&self) -> bool {
        self.kind == ReasonKind::Error
    }

    pub(crate) fn from_json(v: &Value) -> Reason {
        Reason {
            kind: ReasonKind::parse(v.get("kind").and_then(Value::as_str)),
            rule_id: v.get("ruleId").and_then(Value::as_str).map(str::to_owned),
            in_rollout: v.get("inRollout").and_then(Value::as_bool),
            error_kind: ErrorKind::parse(v.get("errorKind").and_then(Value::as_str)),
        }
    }
}

/// A flag's value for one context, with the variation and the reason.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalResult {
    pub flag_key: String,
    /// The served value: a bool, string, number, null, object or array.
    pub value: Value,
    /// The served variation's key, or `None` when the fallback was returned.
    pub variation: Option<String>,
    pub reason: Reason,
    /// The flag config version this result came from, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
}

impl EvalResult {
    pub(crate) fn error(flag_key: &str, fallback: Value, kind: ErrorKind) -> Self {
        EvalResult {
            flag_key: flag_key.into(),
            value: fallback,
            variation: None,
            reason: Reason::error(kind),
            version: None,
        }
    }

    /// Parses one entry of a `/sdk/v1/evaluate` response. Unknown reason kinds become errors.
    #[cfg_attr(not(feature = "client"), allow(dead_code))]
    pub(crate) fn from_json(key: &str, v: &Value) -> EvalResult {
        EvalResult {
            flag_key: v
                .get("flagKey")
                .and_then(Value::as_str)
                .unwrap_or(key)
                .to_owned(),
            value: v.get("value").cloned().unwrap_or(Value::Null),
            variation: v
                .get("variation")
                .and_then(Value::as_str)
                .map(str::to_owned),
            reason: match v.get("reason") {
                Some(r @ Value::Object(_)) => Reason::from_json(r),
                _ => Reason::error(ErrorKind::MalformedFlag),
            },
            version: v.get("version").and_then(Value::as_f64).map(|f| f as i64),
        }
    }
}
