# Rollout Lab for Python

Feature flags, percentage rollouts and A/B/n experiments from [Rollout Lab](https://rolloutlab.dev), for
Django, FastAPI, Flask, Celery workers and scripts.

- **Local evaluation** with a server key: the ruleset is downloaded once and flags evaluate in
  microseconds, in your process, and keep working if Rollout Lab is unreachable.
- **Sync and asyncio clients.** Flag reads are plain function calls in both.
- **Same answers as every other Rollout Lab SDK:** evaluation and bucketing are tested against shared cases.
- **No dependencies.** Python 3.9 and later, fully typed.

## Install

```sh
pip install rolloutlab
```

## Quick start

```python
import os
from rolloutlab import RolloutlabClient

flags = RolloutlabClient(os.environ["ROLLOUTLAB_SERVER_KEY"])
flags.ready()  # waits for the first fetch, success or failure

ctx = {"key": user.id, "plan": user.plan, "country": request.headers.get("cf-ipcountry")}
if flags.is_enabled("checkout.one-page", ctx):
    ...  # new path
```

Create one client per process and reuse it. A daemon thread refreshes flags every 30 seconds (with ETags, so
an unchanged ruleset costs one tiny `304`) and sends events every 5 seconds. Queued events are sent when you
call `flags.close()`, when a `with` block ends, and when the interpreter exits.

## FastAPI and other asyncio apps

```python
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from rolloutlab import AsyncRolloutlabClient

flags = AsyncRolloutlabClient(os.environ["ROLLOUTLAB_SERVER_KEY"])

@asynccontextmanager
async def lifespan(app: FastAPI):
    await flags.ready()
    yield
    await flags.close()  # sends queued events

app = FastAPI(lifespan=lifespan)

@app.get("/checkout")
async def checkout(request: Request):
    layout = flags.string_variation("checkout.layout", "classic", {"key": request.state.user_id})
    return {"layout": layout}
```

## Reading flags

| Method | Returns |
|---|---|
| `is_enabled(key, context)` | `bool`, `False` if unknown |
| `bool_variation(key, fallback, context)` | `bool` |
| `string_variation(key, fallback, context)` | `str` |
| `number_variation(key, fallback, context)` | `int` or `float` |
| `json_variation(key, fallback, context)` | `dict` or `list` |
| `variation(key, fallback, context)` | any flag value |
| `detail(key, fallback, context)` | `EvalResult` with `value`, `variation` and `reason` |
| `all(context)` | every flag's value |

`context` is optional when the client has a default context (`context=` or `identify()`). Reads never
raise: you get the fallback when the flag doesn't exist, values haven't loaded or the value has the wrong
type, and `detail()` says why.

```python
d = flags.detail("pricing.annual-first", "monthly", ctx)
print(d.value, d.reason.kind, d.reason.rule_id)  # annual RULE_MATCH paid-plans
```

Record conversions for experiments with `flags.track("checkout.completed", 49, ctx)`.

Full docs: https://rolloutlab.dev/docs/python/

## License

MIT
