package dev.rolloutlab.android

/**
 * Somewhere to keep the last flags the SDK fetched, so an app that starts offline serves the values it saw last time
 * instead of fallbacks. The SDK stores one JSON string.
 *
 * On Android use [SharedPreferencesFlagCache]. Called on a background thread.
 */
public interface FlagCache {
    /** Returns what was last written, or null. */
    public fun read(): String?

    /** Replaces the stored data. */
    public fun write(data: String)
}

/** A [FlagCache] that lives only as long as the process. Useful in tests. */
public class MemoryFlagCache(@Volatile public var data: String? = null) : FlagCache {
    override fun read(): String? = data

    override fun write(data: String) {
        this.data = data
    }
}
