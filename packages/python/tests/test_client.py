import asyncio
import json
import os
import threading
import time
import unittest
from typing import Any, Dict, List, Optional

from rolloutlab import (
    AsyncRolloutlabClient,
    HttpRequest,
    HttpResponse,
    RolloutlabClient,
    RolloutlabError,
    create_client,
)


def bool_flag(key: str, enabled: bool = True, version: int = 1, **config: Any) -> Dict[str, Any]:
    cfg = {"enabled": enabled, "offVariation": "off", "fallthrough": {"variation": "on"}, "version": version}
    cfg.update(config)
    return {
        "key": key,
        "kind": "boolean",
        "variations": [{"key": "off", "value": False}, {"key": "on", "value": True}],
        "config": cfg,
    }


LAYOUT = {
    "key": "checkout.layout",
    "kind": "string",
    "variations": [{"key": "classic", "value": "classic"}, {"key": "one-page", "value": "one-page"}],
    "config": {
        "enabled": True,
        "offVariation": "classic",
        "rules": [
            {
                "id": "paid",
                "clauses": [{"attribute": "plan", "op": "in", "values": ["pro"]}],
                "serve": {"variation": "one-page"},
            }
        ],
        "fallthrough": {"variation": "classic"},
        "version": 3,
    },
}

ROLLOUT = bool_flag(
    "search.new", fallthrough={"rollout": [{"variation": "off", "weight": 50}, {"variation": "on", "weight": 50}]}
)


class FakeServer:
    """Answers like the Rollout Lab API and records every request."""

    def __init__(self, flags: Optional[List[Dict[str, Any]]] = None) -> None:
        self.flags = flags if flags is not None else [bool_flag("banner"), LAYOUT, ROLLOUT]
        self.requests: List[HttpRequest] = []
        self.events: List[Dict[str, Any]] = []
        self.etag = '"v1"'
        self.fail_events = False
        self.fail_flags = False
        self.results: Dict[str, Any] = {}
        self.lock = threading.Lock()

    def __call__(self, req: HttpRequest) -> HttpResponse:
        with self.lock:
            self.requests.append(req)
        path = req.url.split("/sdk/v1/")[-1]
        if path == "flags":
            if self.fail_flags:
                return HttpResponse(500)
            if req.headers.get("if-none-match") == self.etag:
                return HttpResponse(304)
            return HttpResponse(200, {"etag": self.etag}, json.dumps({"flags": self.flags}).encode())
        if path == "evaluate":
            return HttpResponse(200, {}, json.dumps({"results": self.results}).encode())
        if path == "events":
            if self.fail_events:
                return HttpResponse(503)
            with self.lock:
                self.events.extend(json.loads(req.body or b"{}")["events"])
            return HttpResponse(202)
        return HttpResponse(404)

    async def aio(self, req: HttpRequest) -> HttpResponse:
        return self(req)

    def paths(self) -> List[str]:
        return [r.method + " " + r.url.split("/sdk/v1/")[-1] for r in self.requests]


def client(server: FakeServer, sdk_key: str = "rl_srv_test", **opts: Any) -> RolloutlabClient:
    opts.setdefault("poll_interval", 0)
    opts.setdefault("flush_interval", 0)
    c = RolloutlabClient(sdk_key, transport=server, base_url="https://api.test/", **opts)
    assert c.ready(5)
    return c


BEN = {"key": "user-ben", "plan": "pro"}
ANA = {"key": "user-ana", "plan": "free"}


class LocalMode(unittest.TestCase):
    def test_server_key_picks_local_mode_and_sends_headers(self) -> None:
        s = FakeServer()
        c = client(s)
        self.assertEqual(c.mode, "local")
        req = s.requests[0]
        self.assertEqual(req.url, "https://api.test/sdk/v1/flags")
        self.assertEqual(req.headers["x-rolloutlab-key"], "rl_srv_test")
        self.assertTrue(req.headers["user-agent"].startswith("rolloutlab-python/"))
        c.close()

    def test_typed_reads_fallbacks_and_reasons(self) -> None:
        s = FakeServer()
        c = client(s)
        self.assertTrue(c.is_enabled("banner", BEN))
        self.assertEqual(c.string_variation("checkout.layout", "classic", BEN), "one-page")
        self.assertEqual(c.string_variation("checkout.layout", "classic", ANA), "classic")
        d = c.detail("checkout.layout", "classic", BEN)
        self.assertEqual(d.reason.to_dict(), {"kind": "RULE_MATCH", "ruleId": "paid", "inRollout": False})
        self.assertEqual(d.variation, "one-page")
        self.assertEqual(d.version, 3)
        # missing flag
        self.assertFalse(c.is_enabled("nope", BEN))
        self.assertEqual(c.detail("nope", "x", BEN).reason.error_kind, "FLAG_NOT_FOUND")
        self.assertEqual(c.detail("nope", "x", BEN).flag_key, "nope")
        # wrong type
        w = c.detail("checkout.layout", 5, BEN)
        self.assertEqual((w.value, w.reason.error_kind), (5, "WRONG_TYPE"))
        self.assertEqual(c.number_variation("checkout.layout", 1, BEN), 1)
        self.assertEqual(c.json_variation("checkout.layout", {"a": 1}, BEN), {"a": 1})
        self.assertEqual(
            c.all(BEN),
            {"banner": True, "checkout.layout": "one-page", "search.new": c.variation("search.new", None, BEN)},
        )
        c.close()

    def test_default_context_and_no_context(self) -> None:
        s = FakeServer()
        c = client(s)
        self.assertEqual(c.detail("banner", False).reason.error_kind, "MALFORMED_FLAG")
        self.assertEqual(c.all(), {})
        c.identify(BEN)
        self.assertEqual(c.context, BEN)
        self.assertEqual(c.string_variation("checkout.layout", "classic"), "one-page")
        self.assertEqual(s.paths(), ["GET flags"])  # local identify doesn't fetch
        c.close()

    def test_etag_and_304(self) -> None:
        s = FakeServer()
        c = client(s)
        c.refresh()
        self.assertEqual(s.requests[1].headers["if-none-match"], '"v1"')
        self.assertTrue(c.is_enabled("banner", BEN))
        c.close()

    def test_change_listener_gets_changed_keys(self) -> None:
        s = FakeServer()
        c = client(s)
        seen: List[List[str]] = []
        remove = c.on_change(seen.append)
        s.flags = [bool_flag("banner", enabled=False, version=2), LAYOUT, ROLLOUT, bool_flag("new")]
        s.etag = '"v2"'
        c.refresh()
        self.assertEqual(seen, [["banner", "new"]])
        self.assertFalse(c.is_enabled("banner", BEN))
        remove()
        s.flags = [bool_flag("banner", version=3)]
        s.etag = '"v3"'
        c.refresh()
        self.assertEqual(len(seen), 1)
        c.close()

    def test_bootstrap_until_first_fetch_and_errors_to_on_error(self) -> None:
        s = FakeServer()
        s.fail_flags = True
        errors: List[BaseException] = []
        c = client(s, bootstrap={"banner": True}, on_error=errors.append)
        self.assertTrue(c.is_enabled("banner", BEN))
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], RolloutlabError)
        with self.assertRaises(RolloutlabError):
            c.refresh()
        c.close()

    def test_network_exception_never_breaks_reads(self) -> None:
        def broken(req: HttpRequest) -> HttpResponse:
            raise OSError("offline")

        errors: List[BaseException] = []
        c = RolloutlabClient("rl_srv_x", transport=broken, poll_interval=0, flush_interval=0, on_error=errors.append)
        self.assertTrue(c.ready(5))
        self.assertFalse(c.is_enabled("banner", BEN))
        self.assertEqual(c.string_variation("checkout.layout", "classic", BEN), "classic")
        self.assertEqual(len(errors), 1)
        c.close()

    def test_mode_and_key_validation(self) -> None:
        with self.assertRaises(ValueError):
            RolloutlabClient("", transport=FakeServer())
        with self.assertRaises(ValueError):
            RolloutlabClient("rl_srv_x", transport=FakeServer(), mode="edge")


class RemoteMode(unittest.TestCase):
    def test_client_key_posts_context(self) -> None:
        s = FakeServer()
        s.results = {
            "banner": {
                "value": True,
                "variation": "on",
                "reason": {"kind": "FALLTHROUGH", "inRollout": False},
                "version": 1,
            },
            "checkout.layout": {
                "value": "one-page",
                "variation": "one-page",
                "reason": {"kind": "RULE_MATCH", "ruleId": "paid"},
            },
        }
        c = client(s, sdk_key="rl_cli_test", context=BEN)
        self.assertEqual(c.mode, "remote")
        self.assertEqual(s.paths(), ["POST evaluate"])
        self.assertEqual(json.loads(s.requests[0].body or b""), {"context": BEN})
        self.assertTrue(c.is_enabled("banner"))
        d = c.detail("checkout.layout", "classic")
        self.assertEqual((d.value, d.reason.rule_id), ("one-page", "paid"))
        self.assertEqual(c.detail("nope", "x").reason.error_kind, "FLAG_NOT_FOUND")
        self.assertEqual(c.all(), {"banner": True, "checkout.layout": "one-page"})

        changed: List[List[str]] = []
        c.on_change(changed.append)
        s.results = dict(s.results, banner={"value": False, "variation": "off", "reason": {"kind": "OFF"}})
        c.identify(ANA)
        self.assertEqual(json.loads(s.requests[-1].body or b""), {"context": ANA})
        self.assertEqual(changed, [["banner"]])
        c.close()

    def test_no_context_skips_fetch(self) -> None:
        s = FakeServer()
        c = client(s, sdk_key="rl_cli_test")
        self.assertEqual(s.requests, [])
        c.close()


class Events(unittest.TestCase):
    def test_dedupes_exposures_sends_summaries_and_tracks(self) -> None:
        s = FakeServer()
        c = client(s)
        for _ in range(3):
            c.is_enabled("banner", BEN)
            c.variation("search.new", False, BEN)
        c.is_enabled("banner", ANA)
        c.is_enabled("nope", BEN)  # no variation, no event
        c.track("checkout.completed", 49, BEN)
        c.track("signup", context=ANA)
        c.track("no-context")  # ignored without a context
        c.flush()
        by_type: Dict[str, List[Dict[str, Any]]] = {}
        for e in s.events:
            by_type.setdefault(e["type"], []).append(e)
        self.assertEqual(
            [(e["flagKey"], e["contextKey"]) for e in by_type["evaluation"]],
            [("banner", "user-ben"), ("banner", "user-ana")],
        )
        self.assertEqual([(e["flagKey"], e["contextKey"]) for e in by_type["exposure"]], [("search.new", "user-ben")])
        self.assertEqual(
            sorted((e["flagKey"], e["variation"], e["value"]) for e in by_type["summary"]),
            [("banner", "on", 4), ("search.new", by_type["exposure"][0]["variation"], 3)],
        )
        self.assertEqual(by_type["summary"][0]["contextKey"], "sdk")
        self.assertEqual(
            [(e["metric"], e.get("value"), e["contextKey"]) for e in by_type["track"]],
            [("checkout.completed", 49, "user-ben"), ("signup", None, "user-ana")],
        )
        self.assertNotIn("value", by_type["track"][1])
        self.assertIsInstance(by_type["track"][0]["ts"], int)
        c.flush()  # nothing queued: no request
        self.assertEqual(s.paths().count("POST events"), 1)
        c.close()

    def test_expose_all(self) -> None:
        s = FakeServer()
        c = client(s, expose_all=True)
        c.is_enabled("banner", BEN)
        c.flush()
        self.assertEqual([e["type"] for e in s.events if e["type"] != "summary"], ["exposure"])
        c.close()

    def test_batches_of_1000_and_requeue_on_failure(self) -> None:
        s = FakeServer()
        c = client(s)
        for i in range(2500):
            c.track("m", i, {"key": f"u{i}"})
        s.fail_events = True
        with self.assertRaises(RolloutlabError):
            c.flush()
        self.assertEqual(s.events, [])
        s.fail_events = False
        c.flush()
        sizes = [len(json.loads(r.body or b"")["events"]) for r in s.requests if r.url.endswith("/events")]
        self.assertEqual(sizes, [1000, 1000, 1000, 500])
        self.assertEqual([e["value"] for e in s.events], list(range(2500)))
        c.close()

    def test_close_flushes_and_with_block(self) -> None:
        s = FakeServer()
        with RolloutlabClient("rl_srv_x", transport=s, poll_interval=0, flush_interval=0) as c:
            self.assertTrue(c.is_enabled("banner", BEN))
            c.track("done", context=BEN)
        self.assertIn("done", [e.get("metric") for e in s.events])
        n = len(s.requests)
        c.close()
        c.refresh()
        self.assertEqual(len(s.requests), n)

    def test_create_client(self) -> None:
        s = FakeServer()
        c = create_client("rl_srv_x", transport=s, poll_interval=0, flush_interval=0)
        self.assertIsInstance(c, RolloutlabClient)
        c.close()


class Timers(unittest.TestCase):
    def test_polls_and_flushes_on_the_interval(self) -> None:
        s = FakeServer()
        c = RolloutlabClient("rl_srv_x", transport=s, poll_interval=0.05, flush_interval=0.05)
        c.ready(5)
        c.track("tick", context=BEN)
        deadline = time.time() + 5
        while time.time() < deadline and (s.paths().count("GET flags") < 3 or not s.events):
            time.sleep(0.02)
        self.assertGreaterEqual(s.paths().count("GET flags"), 3)
        self.assertEqual(s.events[0]["metric"], "tick")
        c.close()
        n = len(s.requests)
        time.sleep(0.15)
        self.assertEqual(len(s.requests), n)
        self.assertFalse(c._thread.is_alive())


@unittest.skipUnless(hasattr(os, "fork"), "needs fork()")
class Fork(unittest.TestCase):
    def test_child_process_gets_a_new_polling_thread(self) -> None:
        s = FakeServer()
        c = RolloutlabClient("rl_srv_x", transport=s, poll_interval=0.05, flush_interval=0)
        c.ready(5)
        c.track("parent-only", context=BEN)
        r, w = os.pipe()
        pid = os.fork()
        if pid == 0:  # child: report how many fetches happen here, then exit without cleanup
            try:
                os.close(r)
                before = len(s.requests)
                time.sleep(0.3)
                alive = c._thread.is_alive()
                queued = len(c._queue)
                os.write(w, json.dumps([len(s.requests) - before, alive, queued]).encode())
            finally:
                os._exit(0)
        os.close(w)
        _, status = os.waitpid(pid, 0)
        with os.fdopen(r) as f:
            fetched, alive, queued = json.loads(f.read())
        self.assertEqual(status, 0)
        self.assertGreaterEqual(fetched, 2)
        self.assertTrue(alive)
        self.assertEqual(queued, 0)
        c.close()
        self.assertIn("parent-only", [e.get("metric") for e in s.events])


class Async(unittest.TestCase):
    def test_async_client(self) -> None:
        async def main() -> FakeServer:
            s = FakeServer()
            async with AsyncRolloutlabClient("rl_srv_x", transport=s.aio, poll_interval=0.05, flush_interval=0) as c:
                self.assertTrue(c.is_enabled("banner", BEN))
                self.assertEqual(c.string_variation("checkout.layout", "classic", BEN), "one-page")
                c.track("checkout.completed", 49, BEN)
                await asyncio.sleep(0.2)
                self.assertGreaterEqual(s.paths().count("GET flags"), 3)
            n = len(s.requests)
            await asyncio.sleep(0.1)
            self.assertEqual(len(s.requests), n)
            return s

        s = asyncio.run(main())
        self.assertIn("checkout.completed", [e.get("metric") for e in s.events])

    def test_async_client_created_outside_a_loop(self) -> None:
        s = FakeServer()
        c = AsyncRolloutlabClient("rl_cli_x", transport=s.aio, context=BEN, poll_interval=0, flush_interval=0)
        s.results = {"banner": {"value": True, "variation": "on", "reason": {"kind": "FALLTHROUGH"}}}

        async def main() -> None:
            self.assertTrue(await c.ready(5))
            self.assertTrue(c.is_enabled("banner"))
            await c.identify(ANA)
            await c.close()

        asyncio.run(main())
        self.assertEqual(s.paths(), ["POST evaluate", "POST evaluate", "POST events"])

    def test_async_errors_go_to_on_error(self) -> None:
        async def broken(req: HttpRequest) -> HttpResponse:
            raise OSError("offline")

        errors: List[BaseException] = []

        async def main() -> None:
            c = AsyncRolloutlabClient(
                "rl_srv_x", transport=broken, poll_interval=0, flush_interval=0, on_error=errors.append
            )
            await c.ready()
            self.assertFalse(c.is_enabled("banner", BEN))
            c.is_enabled("banner", BEN)
            c.track("x", context=BEN)
            await c.close()

        asyncio.run(main())
        self.assertEqual(len(errors), 2)  # first fetch, final flush


if __name__ == "__main__":
    unittest.main()
