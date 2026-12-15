import Foundation

/// How the client evaluates flags.
public enum RolloutLabMode: String, Sendable {
    /// Download the ruleset and evaluate in-process. Needs a server key (`rl_srv_…`). For Swift on the server.
    case local
    /// Ask the API to evaluate for the current context, so targeting rules never ship inside the app.
    /// Use with a client key (`rl_cli_…`) in iOS and macOS apps.
    case remote
}

/// Feature flag client for iOS, macOS, tvOS, watchOS and server-side Swift.
///
/// Create one per app (or process) and keep it. Flag reads are synchronous and never throw: on any problem they return
/// your default, and `detail(_:default:context:)` tells you why. The client is thread-safe.
///
/// ```swift
/// let flags = RolloutLabClient(sdkKey: "rl_cli_…", context: ["key": "user-1"])
/// await flags.ready()
/// if flags.isEnabled("checkout.one-page") { … }
/// ```
public final class RolloutLabClient: @unchecked Sendable {
    /// The SDK version, sent in the User-Agent header.
    public static let version = "0.1.0"

    /// Server key (`rl_srv_…`) for local evaluation, or client key (`rl_cli_…`) for apps.
    public let sdkKey: String
    /// API base URL, without a trailing slash.
    public let baseURL: String
    /// Defaults to `.local` for `rl_srv_` keys and `.remote` otherwise.
    public let mode: RolloutLabMode
    /// Seconds between flag refreshes. 0 turns polling off.
    public let pollInterval: TimeInterval
    /// Seconds between event uploads. 0 turns the timer off (call `flush()` yourself).
    public let flushInterval: TimeInterval
    /// Values served before the first fetch completes, and for flags that error.
    public let bootstrap: [String: JSONValue]
    /// Send an exposure for every evaluation, not only rollouts and experiments.
    public let exposeAll: Bool

    private let cache: FlagCache?
    private let transport: HTTPTransport
    private let onError: (@Sendable (Error) -> Void)?
    private let lock = NSLock()
    private var state = State()
    private var startTask: Task<Void, Never>?

    private struct State {
        var context: EvalContext?
        var contextGeneration = 0
        var ruleset: [String: JSONValue] = [:]
        var remote: [String: EvalResult] = [:]
        var etag: String?
        var fetched = false
        var queue: [JSONValue] = []
        var seen = Set<String>()
        var served: [String: Int] = [:]
        var listeners: [UUID: @Sendable ([String]) -> Void] = [:]
        var tasks: [Task<Void, Never>] = []
        var observers: [NSObjectProtocol] = []
        var paused = false
        var closed = false
    }

    /// Creates a client and starts the first fetch. Await `ready()` before reading flags if you need live values.
    ///
    /// - Parameters:
    ///   - sdkKey: A client key (`rl_cli_…`) in apps, or a server key (`rl_srv_…`) on servers.
    ///   - baseURL: The API URL.
    ///   - mode: Defaults to `.local` for server keys and `.remote` for client keys.
    ///   - context: The current user. In remote mode nothing is fetched until there is one; set it later with
    ///     `identify(_:)`.
    ///   - pollInterval: Seconds between refreshes. 0 turns polling off.
    ///   - flushInterval: Seconds between event uploads. 0 turns the timer off.
    ///   - bootstrap: Values to serve before the first fetch (and for flags that error).
    ///   - exposeAll: Send an exposure for every evaluation.
    ///   - cache: Where to keep the last flags between launches, such as `UserDefaultsFlagCache()`.
    ///   - transport: How to make HTTP requests. Defaults to `URLSessionTransport()`.
    ///   - handleAppLifecycle: On iOS and tvOS, pause polling and flush events when the app moves to the background,
    ///     and refresh when it returns.
    ///   - onError: Called with network, parsing and cache errors. Flag reads never throw.
    public init(
        sdkKey: String,
        baseURL: String = "https://api.rolloutlab.dev",
        mode: RolloutLabMode? = nil,
        context: EvalContext? = nil,
        pollInterval: TimeInterval = 30,
        flushInterval: TimeInterval = 5,
        bootstrap: [String: JSONValue] = [:],
        exposeAll: Bool = false,
        cache: FlagCache? = nil,
        transport: HTTPTransport = URLSessionTransport(),
        handleAppLifecycle: Bool = true,
        onError: (@Sendable (Error) -> Void)? = nil
    ) {
        self.sdkKey = sdkKey
        var url = baseURL
        while url.hasSuffix("/") { url.removeLast() }
        self.baseURL = url
        self.mode = mode ?? (sdkKey.hasPrefix("rl_srv_") ? .local : .remote)
        self.pollInterval = pollInterval
        self.flushInterval = flushInterval
        self.bootstrap = bootstrap
        self.exposeAll = exposeAll
        self.cache = cache
        self.transport = transport
        self.onError = onError
        state.context = context

        startTask = Task { [weak self] in
            guard let self else { return }
            await self.restoreCache()
            do { try await self.refresh() } catch { self.onError?(error) }
        }
        var tasks: [Task<Void, Never>] = []
        if pollInterval > 0 {
            tasks.append(repeating(every: pollInterval) { c in if !c.isPaused { try await c.refresh() } })
        }
        if flushInterval > 0 {
            tasks.append(repeating(every: flushInterval) { c in try await c.flush() })
        }
        let observers = handleAppLifecycle ? Lifecycle.observe(self) : []
        withLock {
            state.tasks = tasks
            state.observers = observers
        }
    }

    deinit {
        startTask?.cancel()
        for t in state.tasks { t.cancel() }
        Lifecycle.remove(state.observers)
    }

    private func repeating(every seconds: TimeInterval, _ body: @escaping @Sendable (RolloutLabClient) async throws -> Void)
        -> Task<Void, Never>
    {
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                guard let self, !Task.isCancelled, !self.isClosed else { return }
                do { try await body(self) } catch { self.onError?(error) }
            }
        }
    }

    @discardableResult
    private func withLock<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    private var isClosed: Bool { withLock { state.closed } }
    private var isPaused: Bool { withLock { state.paused } }

    // MARK: Lifecycle

    /// Returns after the first fetch, whether it succeeded or failed. Never throws.
    public func ready() async {
        await startTask?.value
    }

    /// The current default context.
    public var context: EvalContext? { withLock { state.context } }

    /// Switches the default context, for example after sign-in. In remote mode this fetches the new user's values
    /// before returning (errors go to `onError`; the previous values are kept until the fetch succeeds).
    public func identify(_ context: EvalContext) async {
        withLock {
            state.context = context
            state.contextGeneration += 1
        }
        guard mode == .remote else { return }
        do { try await refresh() } catch { onError?(error) }
    }

    /// Stops polling while the app is in the background. Called for you on iOS and tvOS unless you turn off
    /// `handleAppLifecycle`.
    public func pause() {
        withLock { state.paused = true }
    }

    /// Resumes polling and refreshes now.
    public func resume() async {
        withLock { state.paused = false }
        do { try await refresh() } catch { onError?(error) }
    }

    /// Stops polling, sends queued events and stops reporting changes. Call it when a server shuts down; apps can
    /// keep one client for their whole life.
    public func close() async {
        let tasks: [Task<Void, Never>]? = withLock {
            if state.closed { return nil }
            state.closed = true
            defer { state.tasks = [] }
            return state.tasks
        }
        guard let tasks else { return }
        for t in tasks { t.cancel() }
        do { try await flush() } catch { onError?(error) }
        let observers = withLock { () -> [NSObjectProtocol] in
            defer {
                state.observers = []
                state.listeners = [:]
            }
            return state.observers
        }
        Lifecycle.remove(observers)
    }

    // MARK: Changes

    /// Calls `listener` with the keys whose values changed after each fetch (and after restoring the cache).
    /// Returns a function that removes the listener.
    @discardableResult
    public func onChange(_ listener: @escaping @Sendable ([String]) -> Void) -> @Sendable () -> Void {
        let id = UUID()
        withLock { state.listeners[id] = listener }
        return { [weak self] in self?.withLock { _ = self?.state.listeners.removeValue(forKey: id) } }
    }

    /// The keys whose values changed, after each fetch. Each access returns a new stream.
    ///
    /// ```swift
    /// for await keys in flags.changes { … }
    /// ```
    public var changes: AsyncStream<[String]> {
        AsyncStream { continuation in
            let remove = onChange { keys in continuation.yield(keys) }
            continuation.onTermination = { _ in remove() }
        }
    }

    private func emit(_ keys: [String]) {
        guard !keys.isEmpty else { return }
        let listeners = withLock { state.closed ? [] : Array(state.listeners.values) }
        for l in listeners { l(keys) }
    }

    // MARK: Fetching

    private var headers: [String: String] {
        [
            "x-rolloutlab-key": sdkKey, "content-type": "application/json",
            "user-agent": "RolloutLab-Swift/\(Self.version)",
        ]
    }

    private func url(_ path: String) throws -> URL {
        guard let u = URL(string: baseURL + path) else { throw RolloutLabError("bad baseURL \(baseURL)") }
        return u
    }

    /// Fetches flags now and reports changed keys. Throws on network errors (the polling timer sends them to
    /// `onError` instead).
    public func refresh() async throws {
        if isClosed { return }
        switch mode {
        case .local:
            var h = headers
            if let etag = withLock({ state.etag }) { h["if-none-match"] = etag }
            let res = try await transport.send(HTTPRequest(method: "GET", url: url("/sdk/v1/flags"), headers: h))
            if res.status == 304 { return }
            guard (200...299).contains(res.status) else {
                throw RolloutLabError("GET /sdk/v1/flags failed (\(res.status))")
            }
            guard case .array(let flags)? = try JSON.parse(res.body)["flags"] else {
                throw RolloutLabError("GET /sdk/v1/flags returned no flags")
            }
            let etag = res.headers["etag"]
            applyRuleset(flags, etag: etag, fetched: true)
            await saveCache(["flags": .array(flags), "etag": etag.map(JSONValue.string) ?? .null])
        case .remote:
            let (ctx, generation) = withLock { (state.context, state.contextGeneration) }
            guard let ctx else { return }
            let body = JSON.encode(["context": .object(JSONObject(ctx))])
            let res = try await transport.send(
                HTTPRequest(method: "POST", url: url("/sdk/v1/evaluate"), headers: headers, body: Data(body.utf8)))
            guard (200...299).contains(res.status) else {
                throw RolloutLabError("POST /sdk/v1/evaluate failed (\(res.status))")
            }
            guard case .object(let raw)? = try JSON.parse(res.body)["results"] else {
                throw RolloutLabError("POST /sdk/v1/evaluate returned no results")
            }
            // identify() ran while this was in flight: these values are for the previous user.
            guard withLock({ state.contextGeneration }) == generation else { return }
            applyRemote(raw, fetched: true)
            await saveCache(["contextKey": .string(JS.string(ctx["key"])), "results": .object(raw)])
        }
    }

    private func applyRuleset(_ flags: [JSONValue], etag: String?, fetched: Bool) {
        let changed: [String] = withLock {
            var next: [String: JSONValue] = [:]
            for f in flags { if let k = f["key"]?.stringValue { next[k] = f } }
            var changed: [String] = []
            for f in flags {
                guard let k = f["key"]?.stringValue else { continue }
                let old = state.ruleset[k]
                if old == nil || old?["config"]?["version"] != f["config"]?["version"] { changed.append(k) }
            }
            for k in state.ruleset.keys where next[k] == nil { changed.append(k) }
            state.ruleset = next
            state.etag = etag
            if fetched { state.fetched = true }
            return changed
        }
        emit(changed)
    }

    private func applyRemote(_ raw: JSONObject, fetched: Bool) {
        let changed: [String] = withLock {
            var results: [String: EvalResult] = [:]
            var changed: [String] = []
            for (k, v) in raw where v.objectValue != nil {
                let r = EvalResult(key: k, json: v)
                results[k] = r
                if state.remote[k]?.value != r.value || state.remote[k] == nil { changed.append(k) }
            }
            for k in state.remote.keys where results[k] == nil { changed.append(k) }
            state.remote = results
            if fetched { state.fetched = true }
            return changed
        }
        emit(changed)
    }

    // MARK: Cache

    private var cacheID: String { String(hash32(sdkKey), radix: 16) }

    private func saveCache(_ data: JSONObject) async {
        guard let cache else { return }
        var o: JSONObject = ["v": 1, "sdk": .string(cacheID), "mode": .string(mode.rawValue)]
        for (k, v) in data { o[k] = v }
        do { try await cache.write(JSON.encode(.object(o))) } catch { onError?(error) }
    }

    private func restoreCache() async {
        guard let cache, let s = await cache.read() else { return }
        do {
            let data = try JSON.parse(s)
            guard data["v"] == 1, data["sdk"]?.stringValue == cacheID, data["mode"]?.stringValue == mode.rawValue,
                !withLock({ state.fetched })
            else { return }
            switch mode {
            case .local:
                guard case .array(let flags)? = data["flags"] else { return }
                applyRuleset(flags, etag: data["etag"]?.stringValue, fetched: false)
            case .remote:
                // values were evaluated for one user; only reuse them for the same one
                guard let ctx = context, data["contextKey"]?.stringValue == JS.string(ctx["key"]),
                    case .object(let raw)? = data["results"]
                else { return }
                applyRemote(raw, fetched: false)
            }
        } catch {
            onError?(error)
        }
    }

    // MARK: Reading flags

    /// The full result, with the variation and the reason. Useful for debugging.
    ///
    /// - Parameters:
    ///   - key: The flag key.
    ///   - fallback: Served when the flag is missing, not loaded yet, or of a different type than this value.
    ///   - context: Evaluate for this context instead of the current one (local mode only).
    public func detail(_ key: String, default fallback: JSONValue = .null, context: EvalContext? = nil) -> EvalResult {
        let (ctx, flag, remote) = withLock { (context ?? state.context, state.ruleset[key], state.remote[key]) }
        var r: EvalResult
        switch mode {
        case .local:
            guard let ctx else {
                return EvalResult(flagKey: key, value: fallback, variation: nil, reason: .error(.malformedFlag))
            }
            r = evaluate(flag, context: ctx, fallback: fallback)
        case .remote:
            r = remote ?? EvalResult(flagKey: key, value: fallback, variation: nil, reason: .error(.flagNotFound))
        }
        if r.reason.kind == .error, let b = bootstrap[key] { r.value = b }
        if r.reason.kind != .error, !fallback.isNull, JS.typeOf(fallback) != JS.typeOf(r.value) {
            r.value = fallback
            r.reason = .error(.wrongType)
        }
        r.flagKey = key
        if let ctx, let v = r.variation, !v.isEmpty { recordExposure(key, r, contextKey: JS.string(ctx["key"])) }
        return r
    }

    /// True only if the flag exists and serves `true`.
    public func isEnabled(_ key: String, context: EvalContext? = nil) -> Bool {
        bool(key, default: false, context: context)
    }

    /// A boolean flag's value.
    public func bool(_ key: String, default fallback: Bool, context: EvalContext? = nil) -> Bool {
        detail(key, default: .bool(fallback), context: context).value.boolValue ?? fallback
    }

    /// A string flag's value.
    public func string(_ key: String, default fallback: String, context: EvalContext? = nil) -> String {
        detail(key, default: .string(fallback), context: context).value.stringValue ?? fallback
    }

    /// A number flag's value.
    public func number(_ key: String, default fallback: Double, context: EvalContext? = nil) -> Double {
        detail(key, default: .number(fallback), context: context).value.doubleValue ?? fallback
    }

    /// A number flag's value as an `Int`, or `fallback` if it isn't a whole number.
    public func int(_ key: String, default fallback: Int, context: EvalContext? = nil) -> Int {
        detail(key, default: .number(Double(fallback)), context: context).value.intValue ?? fallback
    }

    /// A JSON flag's value (an object or array).
    public func json(_ key: String, default fallback: JSONValue, context: EvalContext? = nil) -> JSONValue {
        detail(key, default: fallback, context: context).value
    }

    /// A JSON flag decoded into your own `Decodable` type, or `fallback` if it doesn't decode.
    public func decode<T: Decodable>(_ key: String, as type: T.Type = T.self, default fallback: T, context: EvalContext? = nil)
        -> T
    {
        let v = detail(key, default: .null, context: context).value
        guard !v.isNull, let data = JSON.encode(v).data(using: .utf8),
            let decoded = try? JSONDecoder().decode(T.self, from: data)
        else { return fallback }
        return decoded
    }

    /// Every flag's value for `context` (local mode) or for the current context (remote mode).
    public func all(context: EvalContext? = nil) -> [String: JSONValue] {
        let (ctx, ruleset, remote) = withLock { (context ?? state.context, state.ruleset, state.remote) }
        if mode == .remote { return remote.mapValues(\.value) }
        guard let ctx else { return [:] }
        return ruleset.mapValues { evaluate($0, context: ctx).value }
    }

    // MARK: Events

    private static func now() -> JSONValue { .number((Date().timeIntervalSince1970 * 1000).rounded()) }

    /// Records a conversion or metric event for experiments.
    public func track(_ metric: String, value: Double? = nil, context: EvalContext? = nil) {
        withLock {
            guard let ctx = context ?? state.context else { return }
            var e: JSONObject = ["type": "track", "metric": .string(metric)]
            if let value { e["value"] = .number(value) }
            e["contextKey"] = .string(JS.string(ctx["key"]))
            e["ts"] = Self.now()
            state.queue.append(.object(e))
        }
    }

    private func recordExposure(_ flagKey: String, _ r: EvalResult, contextKey: String) {
        let variation = r.variation ?? ""
        let exposure = exposeAll || r.reason.inRollout == true
        withLock {
            let sk = "\(flagKey)\u{0}\(variation)"
            state.served[sk, default: 0] += 1
            guard state.seen.insert("\(sk)\u{0}\(contextKey)").inserted else { return }
            if state.seen.count > 50_000 { state.seen.removeAll() }
            state.queue.append([
                "type": .string(exposure ? "exposure" : "evaluation"), "flagKey": .string(flagKey),
                "variation": .string(variation), "contextKey": .string(contextKey), "ts": Self.now(),
            ])
        }
    }

    /// Sends queued events now. Called for you when an iOS app moves to the background and by `close()`.
    public func flush() async throws {
        let batch: [JSONValue] = withLock {
            if !state.served.isEmpty {
                let ctx = state.context.map { JS.string($0["key"]) } ?? "sdk"
                let ts = Self.now()
                for (sk, count) in state.served.sorted(by: { $0.key < $1.key }) {
                    let parts = sk.split(separator: "\u{0}", maxSplits: 1, omittingEmptySubsequences: false)
                    state.queue.append([
                        "type": "summary", "flagKey": .string(String(parts[0])),
                        "variation": .string(parts.count > 1 ? String(parts[1]) : ""),
                        "value": .number(Double(count)), "contextKey": .string(ctx), "ts": ts,
                    ])
                }
                state.served.removeAll()
            }
            let n = min(state.queue.count, 1000)
            defer { state.queue.removeFirst(n) }
            return Array(state.queue.prefix(n))
        }
        guard !batch.isEmpty else { return }
        do {
            let body = JSON.encode(["events": .array(batch)])
            let res = try await transport.send(
                HTTPRequest(method: "POST", url: url("/sdk/v1/events"), headers: headers, body: Data(body.utf8)))
            guard (200...299).contains(res.status) else {
                throw RolloutLabError("POST /sdk/v1/events failed (\(res.status))")
            }
        } catch {
            // put events back (bounded) and surface the error
            withLock {
                let room = max(0, min(batch.count, 5000 - state.queue.count))
                state.queue.insert(contentsOf: batch.prefix(room), at: 0)
            }
            throw error
        }
        if withLock({ !state.queue.isEmpty }) { try await flush() }
    }
}
