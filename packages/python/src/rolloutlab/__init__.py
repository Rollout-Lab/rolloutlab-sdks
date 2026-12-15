"""Rollout Lab feature flags and experiments for Python.

    from rolloutlab import RolloutlabClient

    flags = RolloutlabClient(os.environ["ROLLOUTLAB_SERVER_KEY"])
    flags.ready()
    if flags.is_enabled("checkout.one-page", {"key": user.id, "plan": user.plan}):
        ...

See https://rolloutlab.dev/docs/python/
"""

from ._hash import bucket, hash32
from ._version import __version__
from .client import LOCAL, REMOTE, AsyncRolloutlabClient, RolloutlabClient, RolloutlabError, create_client
from .evaluate import clause_matches, evaluate, evaluate_all
from .http import HttpRequest, HttpResponse
from .types import (
    ERROR,
    FALLTHROUGH,
    FLAG_NOT_FOUND,
    MALFORMED_FLAG,
    OFF,
    RULE_MATCH,
    TARGET_MATCH,
    WRONG_TYPE,
    Context,
    EvalReason,
    EvalResult,
)

__all__ = [
    "__version__",
    "RolloutlabClient",
    "AsyncRolloutlabClient",
    "RolloutlabError",
    "create_client",
    "LOCAL",
    "REMOTE",
    "Context",
    "EvalReason",
    "EvalResult",
    "HttpRequest",
    "HttpResponse",
    "evaluate",
    "evaluate_all",
    "clause_matches",
    "hash32",
    "bucket",
    "OFF",
    "TARGET_MATCH",
    "RULE_MATCH",
    "FALLTHROUGH",
    "ERROR",
    "FLAG_NOT_FOUND",
    "MALFORMED_FLAG",
    "WRONG_TYPE",
]
