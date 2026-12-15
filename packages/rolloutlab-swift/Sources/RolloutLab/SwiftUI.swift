#if canImport(Combine)
    import Combine
    import Foundation

    /// Flags for SwiftUI. Views that read flags through it update when values change.
    ///
    /// ```swift
    /// @StateObject private var flags = RolloutLabFlags(client: client)
    ///
    /// var body: some View {
    ///     if flags.isEnabled("checkout.one-page") { OnePageCheckout() } else { ClassicCheckout() }
    /// }
    /// ```
    @MainActor
    public final class RolloutLabFlags: ObservableObject {
        public let client: RolloutLabClient
        /// False until the first fetch finishes (or fails).
        @Published public private(set) var isReady = false
        /// Bumps on every change, so SwiftUI re-renders views that read flags.
        @Published public private(set) var revision = 0
        private var task: Task<Void, Never>?

        public init(client: RolloutLabClient) {
            self.client = client
            let changes = client.changes
            task = Task { [weak self] in
                await client.ready()
                self?.isReady = true
                self?.revision += 1
                for await _ in changes {
                    guard let self else { return }
                    self.revision += 1
                }
            }
        }

        deinit { task?.cancel() }

        public func isEnabled(_ key: String) -> Bool { client.isEnabled(key) }
        public func bool(_ key: String, default fallback: Bool) -> Bool { client.bool(key, default: fallback) }
        public func string(_ key: String, default fallback: String) -> String { client.string(key, default: fallback) }
        public func number(_ key: String, default fallback: Double) -> Double { client.number(key, default: fallback) }
        public func int(_ key: String, default fallback: Int) -> Int { client.int(key, default: fallback) }
        public func json(_ key: String, default fallback: JSONValue) -> JSONValue { client.json(key, default: fallback) }
        public func detail(_ key: String, default fallback: JSONValue = .null) -> EvalResult {
            client.detail(key, default: fallback)
        }

        /// Switches user (after sign-in or sign-out) and refreshes.
        public func identify(_ context: EvalContext) async { await client.identify(context) }
    }
#endif
