import Foundation

#if canImport(UIKit) && !os(watchOS)
    import UIKit
#endif

/// App lifecycle hooks: pause polling and flush events in the background, refresh on return.
enum Lifecycle {
    static func observe(_ client: RolloutLabClient) -> [NSObjectProtocol] {
        #if canImport(UIKit) && !os(watchOS)
            let center = NotificationCenter.default
            let background = center.addObserver(
                forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
            ) { [weak client] _ in
                guard let client else { return }
                client.pause()
                Task { try? await client.flush() }
            }
            let foreground = center.addObserver(
                forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil
            ) { [weak client] _ in
                guard let client else { return }
                Task { await client.resume() }
            }
            return [background, foreground]
        #else
            return []
        #endif
    }

    static func remove(_ observers: [NSObjectProtocol]) {
        for o in observers { NotificationCenter.default.removeObserver(o) }
    }
}
