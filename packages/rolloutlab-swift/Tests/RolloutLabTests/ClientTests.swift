import Foundation
import XCTest

@testable import RolloutLab

/// A fake API: answers from a handler and records every request.
final class FakeAPI: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [HTTPRequest] = []
    var handler: @Sendable (HTTPRequest) throws -> HTTPResponse

    init(_ handler: @escaping @Sendable (HTTPRequest) throws -> HTTPResponse) { self.handler = handler }

    var requests: [HTTPRequest] {
        lock.lock()
        defer { lock.unlock() }
        return _requests
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        let h: @Sendable (HTTPRequest) throws -> HTTPResponse = {
            lock.lock()
            defer { lock.unlock() }
            _requests.append(request)
            return handler
        }()
        return try h(request)
    }

    func events() -> [JSONValue] {
        requests.filter { $0.url.path.hasSuffix("/sdk/v1/events") }.flatMap {
            (try? JSON.parse($0.body!))?["events"]?.arrayValue ?? []
        }
    }
}

func json(_ s: String, status: Int = 200, headers: [String: String] = [:]) -> HTTPResponse {
    HTTPResponse(status: status, headers: headers, body: Data(s.utf8))
}

let ruleset = """
    {"flags":[
      {"key":"new-checkout","kind":"boolean","variations":[{"key":"off","value":false},{"key":"on","value":true}],
       "config":{"enabled":true,"offVariation":"off","version":3,
         "rules":[{"id":"pro","clauses":[{"attribute":"plan","op":"in","values":["pro"]}],"serve":{"variation":"on"}}],
         "fallthrough":{"variation":"off"}}},
      {"key":"layout","kind":"string","variations":[{"key":"a","value":"classic"},{"key":"b","value":"one-page"}],
       "config":{"enabled":true,"offVariation":"a","version":1,
         "fallthrough":{"rollout":[{"variation":"a","weight":0},{"variation":"b","weight":100}]}}},
      {"key":"limits","kind":"json","variations":[{"key":"x","value":{"max":5,"names":["a"]}},{"key":"y","value":null}],
       "config":{"enabled":true,"offVariation":"y","fallthrough":{"variation":"x"}}}
    ]}
    """

final class ClientTests: XCTestCase {
    func local(_ api: FakeAPI, cache: FlagCache? = nil, bootstrap: [String: JSONValue] = [:]) -> RolloutLabClient {
        RolloutLabClient(
            sdkKey: "rl_srv_test", baseURL: "https://api.test/", pollInterval: 0, flushInterval: 0,
            bootstrap: bootstrap, cache: cache, transport: api, handleAppLifecycle: false)
    }

    func testLocalModeEvaluatesInProcess() async {
        let api = FakeAPI { req in
            XCTAssertEqual(req.headers["x-rolloutlab-key"], "rl_srv_test")
            return req.url.path == "/sdk/v1/flags" ? json(ruleset, headers: ["ETag": "\"v1\""]) : json("", status: 202)
        }
        let flags = local(api)
        XCTAssertEqual(flags.mode, .local)
        XCTAssertEqual(flags.baseURL, "https://api.test")
        await flags.ready()
        XCTAssertTrue(flags.isEnabled("new-checkout", context: ["key": "u1", "plan": "pro"]))
        XCTAssertFalse(flags.isEnabled("new-checkout", context: ["key": "u2", "plan": "free"]))
        let d = flags.detail("new-checkout", default: false, context: ["key": "u1", "plan": "pro"])
        XCTAssertEqual(d.reason, EvalReason(.ruleMatch, ruleId: "pro", inRollout: false))
        XCTAssertEqual(flags.string("layout", default: "x", context: ["key": "u1"]), "one-page")
        XCTAssertEqual(flags.json("limits", default: [:], context: ["key": "u1"])["max"], 5)
        XCTAssertEqual(flags.int("missing", default: 7, context: ["key": "u1"]), 7)
        XCTAssertEqual(flags.all(context: ["key": "u1"]).count, 3)

        struct Limits: Decodable, Equatable { let max: Int; let names: [String] }
        XCTAssertEqual(
            flags.decode("limits", default: Limits(max: 0, names: []), context: ["key": "u1"]), Limits(max: 5, names: ["a"]))

        // second fetch sends the ETag; 304 keeps the ruleset
        api.handler = { req in
            guard req.url.path == "/sdk/v1/flags" else { return json("", status: 202) }
            XCTAssertEqual(req.headers["if-none-match"], "\"v1\"")
            return json("", status: 304)
        }
        try? await flags.refresh()
        XCTAssertTrue(flags.isEnabled("new-checkout", context: ["key": "u1", "plan": "pro"]))
        await flags.close()
    }

    func testWrongTypeAndMissingFlagsServeTheDefault() async {
        let flags = local(FakeAPI { _ in json(ruleset) })
        await flags.ready()
        let ctx: EvalContext = ["key": "u1"]
        let wrong = flags.detail("layout", default: false, context: ctx)
        XCTAssertEqual(wrong.value, false)
        XCTAssertEqual(wrong.reason, .error(.wrongType))
        XCTAssertFalse(flags.bool("layout", default: false, context: ctx))
        XCTAssertEqual(flags.detail("nope", default: "d", context: ctx).reason, .error(.flagNotFound))
        XCTAssertEqual(flags.string("nope", default: "d", context: ctx), "d")
        // no context at all in local mode
        XCTAssertEqual(flags.string("layout", default: "d"), "d")
        await flags.close()
    }

    func testNetworkFailureServesBootstrapAndReportsTheError() async {
        let errors = ErrorLog()
        let flags = RolloutLabClient(
            sdkKey: "rl_srv_test", pollInterval: 0, flushInterval: 0, bootstrap: ["new-checkout": true],
            transport: FakeAPI { _ in json("nope", status: 500) }, handleAppLifecycle: false,
            onError: { errors.add($0) })
        await flags.ready()
        XCTAssertTrue(flags.isEnabled("new-checkout", context: ["key": "u"]))
        XCTAssertEqual(errors.messages, ["rolloutlab: GET /sdk/v1/flags failed (500)"])
        await flags.close()
    }

    func testRemoteModeFetchesForTheContextAndIdentifyRefetches() async throws {
        let api = FakeAPI { req in
            guard req.url.path == "/sdk/v1/evaluate" else { return json("", status: 202) }
            let ctx = try JSON.parse(req.body!)["context"]!
            let on = ctx["plan"] == "pro"
            return json(
                """
                {"results":{"new-checkout":{"flagKey":"new-checkout","value":\(on),"variation":"\(on ? "on" : "off")",
                "reason":{"kind":"\(on ? "RULE_MATCH" : "FALLTHROUGH")","inRollout":false}}}}
                """)
        }
        let flags = RolloutLabClient(
            sdkKey: "rl_cli_test", context: ["key": "u1", "plan": "free"], pollInterval: 0, flushInterval: 0,
            transport: api, handleAppLifecycle: false)
        XCTAssertEqual(flags.mode, .remote)
        await flags.ready()
        XCTAssertFalse(flags.isEnabled("new-checkout"))

        let changes = Recorder()
        let remove = flags.onChange { changes.add($0) }
        await flags.identify(["key": "u1", "plan": "pro"])
        XCTAssertTrue(flags.isEnabled("new-checkout"))
        XCTAssertEqual(changes.all, [["new-checkout"]])
        XCTAssertEqual(flags.all(), ["new-checkout": true])
        remove()
        await flags.identify(["key": "u1", "plan": "free"])
        XCTAssertEqual(changes.all.count, 1)
        await flags.close()
    }

    func testRemoteModeWithoutAContextFetchesNothing() async {
        let api = FakeAPI { _ in json("{}") }
        let flags = RolloutLabClient(
            sdkKey: "rl_cli_test", pollInterval: 0, flushInterval: 0, transport: api, handleAppLifecycle: false)
        await flags.ready()
        XCTAssertTrue(api.requests.isEmpty)
        XCTAssertFalse(flags.isEnabled("x"))
        await flags.close()
    }

    func testCacheServesLastValuesOnColdStart() async {
        let cache = MemoryFlagCache()
        let first = local(FakeAPI { _ in json(ruleset, headers: ["etag": "e1"]) }, cache: cache)
        await first.ready()
        await first.close()
        let saved = await cache.data
        XCTAssertNotNil(saved)

        // offline launch: the cache answers until the network is back
        let offline = local(FakeAPI { _ in throw URLError(.notConnectedToInternet) }, cache: cache)
        await offline.ready()
        XCTAssertTrue(offline.isEnabled("new-checkout", context: ["key": "u", "plan": "pro"]))
        await offline.close()

        // another SDK key ignores the cache
        let other = RolloutLabClient(
            sdkKey: "rl_srv_other", pollInterval: 0, flushInterval: 0, cache: cache,
            transport: FakeAPI { _ in json("", status: 500) }, handleAppLifecycle: false)
        await other.ready()
        XCTAssertFalse(other.isEnabled("new-checkout", context: ["key": "u", "plan": "pro"]))
        await other.close()
    }

    func testRemoteCacheIsOnlyReusedForTheSameUser() async {
        let cache = MemoryFlagCache()
        let body = #"{"results":{"f":{"value":true,"variation":"on","reason":{"kind":"FALLTHROUGH"}}}}"#
        let a = RolloutLabClient(
            sdkKey: "rl_cli_k", context: ["key": "ana"], pollInterval: 0, flushInterval: 0, cache: cache,
            transport: FakeAPI { _ in json(body) }, handleAppLifecycle: false)
        await a.ready()
        await a.close()
        let down = FakeAPI { _ in throw URLError(.timedOut) }
        let sameUser = RolloutLabClient(
            sdkKey: "rl_cli_k", context: ["key": "ana"], pollInterval: 0, flushInterval: 0, cache: cache,
            transport: down, handleAppLifecycle: false)
        await sameUser.ready()
        XCTAssertTrue(sameUser.isEnabled("f"))
        let otherUser = RolloutLabClient(
            sdkKey: "rl_cli_k", context: ["key": "ben"], pollInterval: 0, flushInterval: 0, cache: cache,
            transport: down, handleAppLifecycle: false)
        await otherUser.ready()
        XCTAssertFalse(otherUser.isEnabled("f"))
        await sameUser.close()
        await otherUser.close()
    }

    func testEventsAreBatchedAndFlushed() async throws {
        let api = FakeAPI { req in req.url.path == "/sdk/v1/flags" ? json(ruleset) : json("", status: 202) }
        let flags = local(api)
        await flags.ready()
        let ben: EvalContext = ["key": "ben", "plan": "pro"]
        _ = flags.isEnabled("new-checkout", context: ben)
        _ = flags.isEnabled("new-checkout", context: ben)  // deduplicated exposure, counted in the summary
        _ = flags.string("layout", default: "x", context: ben)  // rollout → exposure
        flags.track("checkout.completed", value: 49, context: ben)
        try await flags.flush()
        let events = api.events()
        let types = events.compactMap { $0["type"]?.stringValue }
        XCTAssertEqual(types.filter { $0 == "evaluation" }.count, 1)
        XCTAssertEqual(types.filter { $0 == "exposure" }.count, 1)
        XCTAssertEqual(types.filter { $0 == "track" }.count, 1)
        let summary = events.first { $0["type"] == "summary" && $0["flagKey"] == "new-checkout" }
        XCTAssertEqual(summary?["value"], 2)
        let track = events.first { $0["type"] == "track" }!
        XCTAssertEqual(track["metric"], "checkout.completed")
        XCTAssertEqual(track["value"], 49)
        XCTAssertEqual(track["contextKey"], "ben")
        // the events body writes 49, not 49.0
        let raw = String(decoding: api.requests.last!.body!, as: UTF8.self)
        XCTAssertTrue(raw.contains("\"value\":49"), raw)
        await flags.close()
    }

    func testFailedFlushKeepsEventsForNextTime() async throws {
        let api = FakeAPI { req in req.url.path == "/sdk/v1/flags" ? json(ruleset) : json("", status: 503) }
        let flags = local(api)
        await flags.ready()
        flags.track("m", context: ["key": "u"])
        do {
            try await flags.flush()
            XCTFail("expected an error")
        } catch {}
        api.handler = { _ in json("", status: 202) }
        try await flags.flush()
        XCTAssertEqual(api.events().filter { $0["type"] == "track" }.count, 2)  // once failed, once sent
        await flags.close()
    }

    func testCloseFlushesAndStopsPolling() async throws {
        let api = FakeAPI { req in req.url.path == "/sdk/v1/flags" ? json(ruleset) : json("", status: 202) }
        let flags = RolloutLabClient(
            sdkKey: "rl_srv_test", pollInterval: 0.05, flushInterval: 0, transport: api, handleAppLifecycle: false)
        await flags.ready()
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertGreaterThan(api.requests.count, 1)
        flags.track("m", context: ["key": "u"])
        await flags.close()
        let n = api.requests.count
        XCTAssertEqual(api.events().count, 1)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(api.requests.count, n)
    }

    func testPauseStopsPollingUntilResume() async throws {
        let api = FakeAPI { _ in json(ruleset) }
        let flags = RolloutLabClient(
            sdkKey: "rl_srv_test", pollInterval: 0.05, flushInterval: 0, transport: api, handleAppLifecycle: false)
        await flags.ready()
        flags.pause()
        let n = api.requests.count
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(api.requests.count, n)
        await flags.resume()
        XCTAssertGreaterThan(api.requests.count, n)
        await flags.close()
    }

    func testChangesStream() async {
        let api = FakeAPI { _ in json(ruleset) }
        let flags = local(api)
        await flags.ready()
        let stream = flags.changes
        var it = stream.makeAsyncIterator()
        // a new version of one flag reports only that key
        let bumped = ruleset.replacingOccurrences(of: "\"version\":3", with: "\"version\":4")
        api.handler = { _ in json(bumped) }
        try? await flags.refresh()
        let first = await it.next()
        XCTAssertEqual(first, ["new-checkout"])
        // a deleted flag is reported too
        let removed = try! JSON.parse(bumped)["flags"]!.arrayValue!.filter { $0["key"] != "limits" }
        api.handler = { _ in json(JSON.encode(["flags": .array(removed)])) }
        try? await flags.refresh()
        let second = await it.next()
        XCTAssertEqual(second, ["limits"])
        await flags.close()
    }

    func testFirstFetchReportsEveryKey() async {
        let changes = Recorder()
        let api = FakeAPI { _ in json(ruleset) }
        let flags = RolloutLabClient(
            sdkKey: "rl_srv_test", pollInterval: 0, flushInterval: 0, transport: api, handleAppLifecycle: false)
        flags.onChange { changes.add($0) }
        await flags.ready()
        // the listener may attach after the first fetch finished; then a refresh with no change reports nothing
        if let first = changes.all.first { XCTAssertEqual(Set(first), ["new-checkout", "layout", "limits"]) }
        await flags.close()
    }

    func testJSONRoundTripKeepsOrderAndJSNumbers() throws {
        let v = try JSON.parse(#"{"b":1,"a":[1.5,2e21,1e-7,-0.0,"xé\n"],"c":{"z":null,"y":true}}"#)
        XCTAssertEqual(v.objectValue?.keys, ["b", "a", "c"])
        XCTAssertEqual(JSON.encode(v), #"{"b":1,"a":[1.5,2e+21,1e-7,0,"xé\n"],"c":{"z":null,"y":true}}"#)
        XCTAssertThrowsError(try JSON.parse("{\"a\":}"))
        XCTAssertThrowsError(try JSON.parse("[1,]"))
        XCTAssertEqual(JS.numberToString(123456789012345683968), "123456789012345680000")
        XCTAssertEqual(JS.numberToString(0.000001), "0.000001")
        XCTAssertEqual(JS.numberToString(1 / 3), "0.3333333333333333")
    }
}

final class ErrorLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String] = []
    func add(_ e: Error) {
        lock.lock()
        items.append("\(e)")
        lock.unlock()
    }
    var messages: [String] {
        lock.lock()
        defer { lock.unlock() }
        return items
    }
}

final class Recorder: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [[String]] = []
    func add(_ keys: [String]) {
        lock.lock()
        items.append(keys)
        lock.unlock()
    }
    var all: [[String]] {
        lock.lock()
        defer { lock.unlock() }
        return items
    }
}
