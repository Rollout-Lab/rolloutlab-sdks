"""Result types. Contexts and flags are plain dicts (decoded JSON)."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Any, Dict, Optional

#: The thing being evaluated: a user, device, account, request. ``key`` is required and is what
#: percentage rollouts bucket on by default. Other attributes are used by targeting rules.
Context = Dict[str, Any]

#: Reason kinds, as the API and every SDK report them.
OFF = "OFF"
TARGET_MATCH = "TARGET_MATCH"
RULE_MATCH = "RULE_MATCH"
FALLTHROUGH = "FALLTHROUGH"
ERROR = "ERROR"

#: Error kinds for ``ERROR`` reasons.
FLAG_NOT_FOUND = "FLAG_NOT_FOUND"
MALFORMED_FLAG = "MALFORMED_FLAG"
WRONG_TYPE = "WRONG_TYPE"


@dataclass(frozen=True)
class EvalReason:
    """Why a flag served the value it did."""

    kind: str
    rule_id: Optional[str] = None
    #: True when the value came from a percentage rollout (eligible for experiments).
    in_rollout: Optional[bool] = None
    error_kind: Optional[str] = None

    @classmethod
    def error(cls, error_kind: str) -> EvalReason:
        return cls(ERROR, error_kind=error_kind)

    def to_dict(self) -> Dict[str, Any]:
        """The JSON shape used by the API and @rolloutlab/js (camelCase, unset fields left out)."""
        out: Dict[str, Any] = {"kind": self.kind}
        if self.rule_id is not None:
            out["ruleId"] = self.rule_id
        if self.in_rollout is not None:
            out["inRollout"] = self.in_rollout
        if self.error_kind is not None:
            out["errorKind"] = self.error_kind
        return out

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> EvalReason:
        rule_id = data.get("ruleId")
        in_rollout = data.get("inRollout")
        error_kind = data.get("errorKind")
        return cls(
            kind=str(data.get("kind", ERROR)),
            rule_id=rule_id if isinstance(rule_id, str) else None,
            in_rollout=in_rollout if isinstance(in_rollout, bool) else None,
            error_kind=error_kind if isinstance(error_kind, str) else None,
        )


@dataclass(frozen=True)
class EvalResult:
    """A flag's value for one context, with the variation and the reason."""

    flag_key: str
    value: Any
    variation: Optional[str]
    reason: EvalReason = field(default_factory=lambda: EvalReason(ERROR))
    version: Optional[int] = None

    def replace(self, **changes: Any) -> EvalResult:
        return replace(self, **changes)

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "flagKey": self.flag_key,
            "value": self.value,
            "variation": self.variation,
            "reason": self.reason.to_dict(),
        }
        if self.version is not None:
            out["version"] = self.version
        return out

    @classmethod
    def from_dict(cls, flag_key: str, data: Dict[str, Any]) -> EvalResult:
        reason = data.get("reason")
        variation = data.get("variation")
        version = data.get("version")
        return cls(
            flag_key=flag_key,
            value=data.get("value"),
            variation=variation if isinstance(variation, str) else None,
            reason=EvalReason.from_dict(reason) if isinstance(reason, dict) else EvalReason(ERROR),
            version=int(version) if isinstance(version, (int, float)) and not isinstance(version, bool) else None,
        )
