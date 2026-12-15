"""Feature flag clients: :class:`RolloutlabClient` (threads) and :class:`AsyncRolloutlabClient` (asyncio).

Both mirror ``@rolloutlab/js``. Flag reads are synchronous and never raise: on any problem they return
the fallback, and :meth:`detail` says why.
"""

from __future__ import annotations

import asyncio
import atexit
import functools
import json
import os
import threading
import time
import weakref
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple

from ._js import MISSING, js_string, js_typeof
from ._version import __version__
from .evaluate import evaluate
from .http import AsyncTransport, HttpRequest, HttpResponse, Transport, async_urllib_transport, urllib_transport
from .types import ERROR, FLAG_NOT_FOUND, MALFORMED_FLAG, WRONG_TYPE, Context, EvalReason, EvalResult

__all__ = ["RolloutlabClient", "AsyncRolloutlabClient", "RolloutlabError", "create_client", "LOCAL", "REMOTE"]

#: Download the ruleset and evaluate in-process. Needs a server key (``rl_srv_…``).
LOCAL = "local"
#: Ask the API to evaluate for the current context; rules never leave the server. For client keys.
REMOTE = "remote"

DEFAULT_BASE_URL = "https://api.rolloutlab.dev"
_MAX_BATCH = 1000
_MAX_QUEUE = 5000
_MAX_SEEN = 50_000

ChangeListener = Callable[[List[str]], None]


class RolloutlabError(Exception):
    """A request to Rollout Lab failed. Raised by refresh() and flush(), never by flag reads."""


def _now_ms() -> int:
    return int(time.time() * 1000)


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


class _ClientCore:
    """State and evaluation shared by the sync and async clients. No I/O happens here."""

    def __init__(
        self,
        sdk_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        mode: Optional[str] = None,
        context: Optional[Context] = None,
        poll_interval: float = 30.0,
        flush_interval: float = 5.0,
        bootstrap: Optional[Mapping[str, Any]] = None,
        expose_all: bool = False,
        on_error: Optional[Callable[[BaseException], None]] = None,
        timeout: float = 10.0,
    ) -> None:
        if not isinstance(sdk_key, str) or not sdk_key:
            raise ValueError("rolloutlab: sdk_key is required")
        if mode is None:
            mode = LOCAL if sdk_key.startswith("rl_srv_") else REMOTE
        if mode not in (LOCAL, REMOTE):
            raise ValueError('rolloutlab: mode must be "local" or "remote"')
        #: Server key (``rl_srv_…``) for local evaluation, or client key (``rl_cli_…``).
        self.sdk_key = sdk_key
        self.base_url = base_url.rstrip("/")
        self.mode = mode
        self.poll_interval = max(0.0, float(poll_interval))
        self.flush_interval = max(0.0, float(flush_interval))
        self.bootstrap: Dict[str, Any] = dict(bootstrap or {})
        self.expose_all = expose_all
        self.on_error = on_error
        self.timeout = timeout
        self._context: Optional[Context] = context
        self._ruleset: Dict[str, Dict[str, Any]] = {}
        self._remote: Dict[str, EvalResult] = {}
        self._etag: Optional[str] = None
        self._lock = threading.Lock()
        self._queue: List[Dict[str, Any]] = []
        self._seen: set = set()
        self._served: Dict[Tuple[str, str], int] = {}
        self._listeners: List[ChangeListener] = []
        self._closed = False

    # --- context ---------------------------------------------------------------------------------

    @property
    def context(self) -> Optional[Context]:
        """The default context set with ``context=`` or :meth:`identify`."""
        return self._context

    def get_context(self) -> Optional[Context]:
        return self._context

    # --- change listeners ------------------------------------------------------------------------

    def on_change(self, listener: ChangeListener) -> Callable[[], None]:
        """Calls ``listener`` with the keys whose values changed after each fetch.

        Returns a function that removes the listener. The sync client calls listeners on its
        background thread.
        """
        self._listeners.append(listener)

        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    def _emit(self, keys: List[str]) -> None:
        if not keys:
            return
        for listener in list(self._listeners):
            try:
                listener(list(keys))
            except Exception as e:  # a listener must not break polling
                self._report(e)

    def _report(self, err: BaseException) -> None:
        if self.on_error is not None:
            try:
                self.on_error(err)
            except Exception:
                pass

    # --- requests and responses ------------------------------------------------------------------

    def _headers(self) -> Dict[str, str]:
        return {
            "x-rolloutlab-key": self.sdk_key,
            "content-type": "application/json",
            "user-agent": f"rolloutlab-python/{__version__}",
        }

    def _refresh_request(self) -> Optional[HttpRequest]:
        if self.mode == LOCAL:
            headers = self._headers()
            if self._etag:
                headers["if-none-match"] = self._etag
            return HttpRequest("GET", f"{self.base_url}/sdk/v1/flags", headers, None, self.timeout)
        if self._context is None:
            return None
        body = json.dumps({"context": self._context}, separators=(",", ":")).encode("utf-8")
        return HttpRequest("POST", f"{self.base_url}/sdk/v1/evaluate", self._headers(), body, self.timeout)

    def _apply_refresh(self, res: HttpResponse) -> None:
        if self.mode == LOCAL:
            if res.status == 304:
                return
            if not res.ok:
                raise RolloutlabError(f"rolloutlab: GET /sdk/v1/flags failed ({res.status})")
            data = json.loads(res.body.decode("utf-8"))
            flags = [f for f in data["flags"] if isinstance(f, dict) and isinstance(f.get("key"), str)]
            self._etag = res.headers.get("etag")
            self._apply_ruleset(flags)
        else:
            if not res.ok:
                raise RolloutlabError(f"rolloutlab: POST /sdk/v1/evaluate failed ({res.status})")
            data = json.loads(res.body.decode("utf-8"))
            raw = data["results"]
            results = {k: EvalResult.from_dict(k, v) for k, v in raw.items() if isinstance(v, dict)}
            changed = [
                k
                for k, r in results.items()
                if k not in self._remote or _dumps(self._remote[k].value) != _dumps(r.value)
            ]
            self._remote = results
            self._emit(changed)

    def _apply_ruleset(self, flags: List[Dict[str, Any]]) -> None:
        def version(f: Optional[Dict[str, Any]]) -> Any:
            cfg = f.get("config") if f else None
            return cfg.get("version") if isinstance(cfg, dict) else None

        old = self._ruleset
        changed = [f["key"] for f in flags if f["key"] not in old or version(old[f["key"]]) != version(f)]
        self._ruleset = {f["key"]: f for f in flags}
        self._emit(changed)

    def _events_request(self) -> Optional[Tuple[HttpRequest, List[Dict[str, Any]]]]:
        with self._lock:
            if self._served:
                ctx = "sdk" if self._context is None else js_string(self._context.get("key", MISSING))
                now = _now_ms()
                for (flag_key, variation), n in self._served.items():
                    self._queue.append(
                        {
                            "type": "summary",
                            "flagKey": flag_key,
                            "variation": variation,
                            "value": n,
                            "contextKey": ctx,
                            "ts": now,
                        }
                    )
                self._served.clear()
            if not self._queue:
                return None
            batch = self._queue[:_MAX_BATCH]
            del self._queue[:_MAX_BATCH]
        body = json.dumps({"events": batch}, separators=(",", ":")).encode("utf-8")
        return HttpRequest("POST", f"{self.base_url}/sdk/v1/events", self._headers(), body, self.timeout), batch

    def _requeue(self, batch: List[Dict[str, Any]]) -> None:
        # put events back (bounded)
        with self._lock:
            room = max(0, _MAX_QUEUE - len(self._queue))
            self._queue[0:0] = batch[:room]

    def _has_events(self) -> bool:
        with self._lock:
            return bool(self._queue)

    # --- flag reads ------------------------------------------------------------------------------

    def detail(self, key: str, fallback: Any = None, context: Optional[Context] = None) -> EvalResult:
        """The full evaluation result, with the variation and the reason. Useful for debugging."""
        ctx = context if context is not None else self._context
        if self.mode == LOCAL:
            if ctx is None:
                return EvalResult(key, fallback, None, EvalReason.error(MALFORMED_FLAG))
            r = evaluate(self._ruleset.get(key), ctx, fallback)
        else:
            r = self._remote.get(key) or EvalResult(key, fallback, None, EvalReason.error(FLAG_NOT_FOUND))
        if r.reason.kind == ERROR and key in self.bootstrap:
            r = r.replace(value=self.bootstrap[key])
        if r.reason.kind != ERROR and fallback is not None and js_typeof(fallback) != js_typeof(r.value):
            r = r.replace(value=fallback, reason=EvalReason.error(WRONG_TYPE))
        if ctx is not None and r.variation:
            self._record_exposure(key, r, js_string(ctx.get("key", MISSING)))
        return r.replace(flag_key=key)

    def variation(self, key: str, fallback: Any = None, context: Optional[Context] = None) -> Any:
        """The flag's value, or ``fallback`` if it's missing, not loaded or of another type."""
        return self.detail(key, fallback, context).value

    def is_enabled(self, key: str, context: Optional[Context] = None) -> bool:
        """True only if the flag exists and serves ``True``."""
        return self.bool_variation(key, False, context)

    def bool_variation(self, key: str, fallback: bool = False, context: Optional[Context] = None) -> bool:
        v = self.variation(key, fallback, context)
        return v if isinstance(v, bool) else fallback

    def string_variation(self, key: str, fallback: str, context: Optional[Context] = None) -> str:
        v = self.variation(key, fallback, context)
        return v if isinstance(v, str) else fallback

    def number_variation(self, key: str, fallback: float, context: Optional[Context] = None) -> Any:
        """A number flag's value. JSON numbers arrive as ``int`` or ``float``."""
        v = self.variation(key, fallback, context)
        return v if _is_number(v) else fallback

    def json_variation(self, key: str, fallback: Any, context: Optional[Context] = None) -> Any:
        """A JSON flag's value: a ``dict`` or a ``list``."""
        v = self.variation(key, fallback, context)
        return v if isinstance(v, (dict, list)) else fallback

    def all(self, context: Optional[Context] = None) -> Dict[str, Any]:
        """Every flag's value for ``context`` (local mode) or the current context (remote mode)."""
        if self.mode == REMOTE:
            return {k: r.value for k, r in self._remote.items()}
        ctx = context if context is not None else self._context
        if ctx is None:
            return {}
        return {k: evaluate(f, ctx).value for k, f in self._ruleset.items()}

    def track(self, metric: str, value: Optional[float] = None, context: Optional[Context] = None) -> None:
        """Record a conversion or metric event for experiments. Sent on the next flush."""
        ctx = context if context is not None else self._context
        if ctx is None:
            return
        event: Dict[str, Any] = {"type": "track", "metric": metric}
        if value is not None:
            event["value"] = value
        event["contextKey"] = js_string(ctx.get("key", MISSING))
        event["ts"] = _now_ms()
        with self._lock:
            self._queue.append(event)

    def _record_exposure(self, flag_key: str, r: EvalResult, context_key: str) -> None:
        variation = r.variation or ""
        with self._lock:
            sk = (flag_key, variation)
            self._served[sk] = self._served.get(sk, 0) + 1
            seen_id = (flag_key, variation, context_key)
            if seen_id in self._seen:
                return
            self._seen.add(seen_id)
            if len(self._seen) > _MAX_SEEN:
                self._seen.clear()
            exposure = self.expose_all or r.reason.in_rollout is True
            self._queue.append(
                {
                    "type": "exposure" if exposure else "evaluation",
                    "flagKey": flag_key,
                    "variation": r.variation,
                    "contextKey": context_key,
                    "ts": _now_ms(),
                }
            )


def _dumps(v: Any) -> str:
    return json.dumps(v, sort_keys=True)


def _close_at_exit(ref: weakref.ref[RolloutlabClient]) -> None:
    client = ref()
    if client is not None:
        client.close()


_forked_clients: weakref.WeakSet[RolloutlabClient] = weakref.WeakSet()


def _restart_after_fork() -> None:
    for client in list(_forked_clients):
        client._after_fork()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_restart_after_fork)


class RolloutlabClient(_ClientCore):
    """Feature flag client for Python servers, workers and scripts.

    Create one per process and reuse it. A daemon thread fetches flags (every ``poll_interval``
    seconds) and sends events (every ``flush_interval`` seconds). Queued events are also sent when
    the client is closed, when a ``with`` block ends, and when the interpreter exits.

    Args:
        sdk_key: Server key (``rl_srv_…``) to evaluate locally, or client key (``rl_cli_…``).
        base_url: API URL. Defaults to ``https://api.rolloutlab.dev``.
        mode: ``"local"`` or ``"remote"``. Defaults to local for server keys, remote otherwise.
        context: Default context. Server apps usually pass one per call instead.
        poll_interval: Seconds between flag refreshes. 0 turns polling off. Default 30.
        flush_interval: Seconds between event flushes. 0 turns the timer off. Default 5.
        bootstrap: Values served before the first fetch completes (and for flags that error).
        expose_all: Send exposures for every evaluation, not only rollouts and experiments.
        on_error: Called with network and parsing errors. Flag reads never raise.
        timeout: Seconds before an HTTP request gives up. Default 10.
        transport: Replaces the HTTP client. See :mod:`rolloutlab.http`.
    """

    def __init__(
        self,
        sdk_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        mode: Optional[str] = None,
        context: Optional[Context] = None,
        poll_interval: float = 30.0,
        flush_interval: float = 5.0,
        bootstrap: Optional[Mapping[str, Any]] = None,
        expose_all: bool = False,
        on_error: Optional[Callable[[BaseException], None]] = None,
        timeout: float = 10.0,
        transport: Optional[Transport] = None,
    ) -> None:
        super().__init__(
            sdk_key,
            base_url=base_url,
            mode=mode,
            context=context,
            poll_interval=poll_interval,
            flush_interval=flush_interval,
            bootstrap=bootstrap,
            expose_all=expose_all,
            on_error=on_error,
            timeout=timeout,
        )
        self._transport: Transport = transport or urllib_transport
        self._ready = threading.Event()
        self._stop = threading.Event()
        self._flush_lock = threading.Lock()
        self._thread = threading.Thread(target=self._run, name="rolloutlab", daemon=True)
        self._thread.start()
        _forked_clients.add(self)
        # A partial per client, so close() unregisters only this one. The weakref lets an
        # unused client be garbage collected.
        self._atexit = functools.partial(_close_at_exit, weakref.ref(self))
        atexit.register(self._atexit)

    def _run(self, first_fetch: bool = True) -> None:
        if first_fetch:
            try:
                self.refresh()
            except Exception as e:
                self._report(e)
            finally:
                self._ready.set()
        next_poll = time.monotonic() + self.poll_interval if self.poll_interval > 0 else None
        next_flush = time.monotonic() + self.flush_interval if self.flush_interval > 0 else None
        while next_poll is not None or next_flush is not None:
            due = min(t for t in (next_poll, next_flush) if t is not None)
            if self._stop.wait(max(0.0, due - time.monotonic())):
                return
            now = time.monotonic()
            if next_poll is not None and now >= next_poll:
                next_poll = now + self.poll_interval
                try:
                    self.refresh()
                except Exception as e:
                    self._report(e)
            if next_flush is not None and now >= next_flush:
                next_flush = now + self.flush_interval
                try:
                    self.flush()
                except Exception as e:
                    self._report(e)

    def _after_fork(self) -> None:
        # Threads don't survive fork(). Pre-fork servers (Gunicorn --preload, uWSGI, Celery) would
        # otherwise get a client that never refreshes, so start a fresh thread in the child.
        # Locks and events may have been held by the parent's thread at fork time: replace them.
        was_ready = self._ready.is_set()
        self._ready = threading.Event()
        if was_ready:
            self._ready.set()
        self._lock = threading.Lock()
        self._flush_lock = threading.Lock()
        with self._lock:
            self._queue.clear()  # the parent sends its own events
            self._served.clear()
            self._seen.clear()
        if self._closed:
            return
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run_after_fork, name="rolloutlab", daemon=True)
        self._thread.start()

    def _run_after_fork(self) -> None:
        if not self._ready.is_set():
            self._run()  # the first fetch hadn't finished in the parent
            return
        self._run(first_fetch=False)

    def ready(self, timeout: Optional[float] = None) -> bool:
        """Blocks until the first fetch has finished, successfully or not.

        Returns False if ``timeout`` seconds pass first. Flags read before then serve
        ``bootstrap`` values or fallbacks.
        """
        return self._ready.wait(timeout)

    def refresh(self) -> None:
        """Fetches flags now. Raises :class:`RolloutlabError` on failure (polling reports to on_error)."""
        if self._closed:
            return
        req = self._refresh_request()
        if req is None:
            return
        self._apply_refresh(self._transport(req))

    def identify(self, context: Context) -> None:
        """Switches the default context, e.g. after sign-in. In remote mode this re-fetches."""
        self._context = context
        if self.mode == REMOTE:
            self.refresh()

    def flush(self) -> None:
        """Sends queued events now. Raises :class:`RolloutlabError` on failure; events are kept."""
        with self._flush_lock:
            while True:
                item = self._events_request()
                if item is None:
                    return
                req, batch = item
                try:
                    res = self._transport(req)
                    if not res.ok:
                        raise RolloutlabError(f"rolloutlab: POST /sdk/v1/events failed ({res.status})")
                except BaseException:
                    self._requeue(batch)
                    raise
                if not self._has_events():
                    return

    def close(self) -> None:
        """Stops polling and sends queued events. Safe to call more than once."""
        if self._closed:
            return
        self._closed = True
        self._stop.set()
        atexit.unregister(self._atexit)
        if self._thread is not threading.current_thread():
            self._thread.join(timeout=self.timeout)
        try:
            self.flush()
        except Exception as e:
            self._report(e)

    def __enter__(self) -> RolloutlabClient:
        self.ready()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()


class AsyncRolloutlabClient(_ClientCore):
    """Feature flag client for asyncio apps (FastAPI, Starlette, aiohttp, Quart).

    Flag reads are plain synchronous calls; fetching and sending events run as tasks on the event
    loop. Use it as ``async with AsyncRolloutlabClient(...) as flags:``, or call
    ``await flags.ready()`` once at startup and ``await flags.close()`` at shutdown.

    Takes the same options as :class:`RolloutlabClient`. ``transport`` is an async callable; the
    default runs ``urllib`` on a worker thread.
    """

    def __init__(
        self,
        sdk_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        mode: Optional[str] = None,
        context: Optional[Context] = None,
        poll_interval: float = 30.0,
        flush_interval: float = 5.0,
        bootstrap: Optional[Mapping[str, Any]] = None,
        expose_all: bool = False,
        on_error: Optional[Callable[[BaseException], None]] = None,
        timeout: float = 10.0,
        transport: Optional[AsyncTransport] = None,
    ) -> None:
        super().__init__(
            sdk_key,
            base_url=base_url,
            mode=mode,
            context=context,
            poll_interval=poll_interval,
            flush_interval=flush_interval,
            bootstrap=bootstrap,
            expose_all=expose_all,
            on_error=on_error,
            timeout=timeout,
        )
        self._transport: AsyncTransport = transport or async_urllib_transport
        self._tasks: List[asyncio.Task[None]] = []
        self._first: Optional[asyncio.Task[None]] = None
        self._flush_lock: Optional[asyncio.Lock] = None
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return  # started by ready() or `async with` once a loop is running
        self.start()

    def start(self) -> None:
        """Starts the first fetch and the polling and flush tasks. Called for you by ready()."""
        if self._first is not None or self._closed:
            return
        self._first = asyncio.ensure_future(self._initial())
        if self.poll_interval > 0:
            self._tasks.append(asyncio.ensure_future(self._every(self.poll_interval, self.refresh)))
        if self.flush_interval > 0:
            self._tasks.append(asyncio.ensure_future(self._every(self.flush_interval, self.flush)))

    async def _initial(self) -> None:
        try:
            await self.refresh()
        except Exception as e:
            self._report(e)

    async def _every(self, seconds: float, fn: Callable[[], Any]) -> None:
        if self._first is not None:
            await asyncio.shield(self._first)
        while not self._closed:
            await asyncio.sleep(seconds)
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self._report(e)

    async def ready(self, timeout: Optional[float] = None) -> bool:
        """Waits until the first fetch has finished, successfully or not. False on timeout."""
        self.start()
        if self._first is None:
            return True
        try:
            await asyncio.wait_for(asyncio.shield(self._first), timeout)
            return True
        except asyncio.TimeoutError:
            return False

    async def refresh(self) -> None:
        """Fetches flags now. Raises :class:`RolloutlabError` on failure."""
        if self._closed:
            return
        req = self._refresh_request()
        if req is None:
            return
        self._apply_refresh(await self._transport(req))

    async def identify(self, context: Context) -> None:
        """Switches the default context. In remote mode this re-fetches."""
        self._context = context
        if self.mode == REMOTE:
            await self.refresh()

    async def flush(self) -> None:
        """Sends queued events now. Raises :class:`RolloutlabError` on failure; events are kept."""
        if self._flush_lock is None:
            self._flush_lock = asyncio.Lock()
        async with self._flush_lock:
            while True:
                item = self._events_request()
                if item is None:
                    return
                req, batch = item
                try:
                    res = await self._transport(req)
                    if not res.ok:
                        raise RolloutlabError(f"rolloutlab: POST /sdk/v1/events failed ({res.status})")
                except BaseException:
                    self._requeue(batch)
                    raise
                if not self._has_events():
                    return

    async def close(self) -> None:
        """Stops polling and sends queued events. Safe to call more than once."""
        if self._closed:
            return
        self._closed = True
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            try:
                await t
            except (asyncio.CancelledError, Exception):
                pass
        try:
            await self.flush()
        except Exception as e:
            self._report(e)

    async def __aenter__(self) -> AsyncRolloutlabClient:
        await self.ready()
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close()


def create_client(sdk_key: str, **options: Any) -> RolloutlabClient:
    """Creates a :class:`RolloutlabClient` (like ``createClient`` in @rolloutlab/js). Takes the same options."""
    return RolloutlabClient(sdk_key, **options)
