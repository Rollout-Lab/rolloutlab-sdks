import Foundation

/// Somewhere to keep the last flags the SDK fetched, so an app that starts offline serves the values it saw last time
/// instead of fallbacks. The SDK stores one JSON string.
public protocol FlagCache: Sendable {
    /// Returns what was last written, or nil.
    func read() async -> String?
    /// Replaces the stored data.
    func write(_ data: String) async throws
}

/// Keeps the cache in `UserDefaults`. A good default for apps.
public struct UserDefaultsFlagCache: FlagCache {
    public let key: String
    private let suiteName: String?

    /// - Parameters:
    ///   - key: The defaults key. Use a different key per client if an app runs more than one.
    ///   - suiteName: An app group suite, to share flags with extensions. Nil uses `UserDefaults.standard`.
    public init(key: String = "dev.rolloutlab.flags", suiteName: String? = nil) {
        self.key = key
        self.suiteName = suiteName
    }

    private var defaults: UserDefaults { suiteName.flatMap(UserDefaults.init(suiteName:)) ?? .standard }

    public func read() async -> String? { defaults.string(forKey: key) }
    public func write(_ data: String) async throws { defaults.set(data, forKey: key) }
}

/// Keeps the cache in a file, written atomically. Use it on servers, or in apps that prefer
/// Application Support over `UserDefaults`.
public struct FileFlagCache: FlagCache {
    public let url: URL

    public init(url: URL) { self.url = url }

    /// `Application Support/RolloutLab/<name>.json` in the app's container.
    public static func applicationSupport(name: String = "flags") throws -> FileFlagCache {
        let dir = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appendingPathComponent("RolloutLab", isDirectory: true)
        return FileFlagCache(url: dir.appendingPathComponent("\(name).json"))
    }

    public func read() async -> String? { try? String(contentsOf: url, encoding: .utf8) }

    public func write(_ data: String) async throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(data.utf8).write(to: url, options: .atomic)
    }
}

/// A cache that lives only as long as the process. Useful in tests.
public actor MemoryFlagCache: FlagCache {
    public private(set) var data: String?
    public init(_ data: String? = nil) { self.data = data }
    public func read() async -> String? { data }
    public func write(_ data: String) async throws { self.data = data }
}
