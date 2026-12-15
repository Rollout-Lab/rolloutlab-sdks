package dev.rolloutlab.android

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle

/**
 * A [FlagCache] in the app's `SharedPreferences`, so a cold start without network serves the values from last time.
 *
 * ```kotlin
 * RolloutlabClient(sdkKey = "rl_cli_…", context = …, cache = SharedPreferencesFlagCache(applicationContext))
 * ```
 */
public class SharedPreferencesFlagCache @JvmOverloads constructor(
    context: Context,
    name: String = "rolloutlab",
    private val key: String = "flags",
) : FlagCache {
    private val prefs = context.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)

    override fun read(): String? = prefs.getString(key, null)

    override fun write(data: String) {
        prefs.edit().putString(key, data).apply()
    }
}

/**
 * Tracks whether any activity is started, and tells the client when the app moves between foreground and background.
 * Uses only `Application.ActivityLifecycleCallbacks`, so it needs no AndroidX dependency.
 */
internal class ForegroundTracker(private val client: RolloutlabClient) : Application.ActivityLifecycleCallbacks {
    private var started = 0
    private var changingConfig = false

    override fun onActivityStarted(activity: Activity?) {
        if (started++ == 0 && !changingConfig) client.onAppForeground()
        changingConfig = false
    }

    override fun onActivityStopped(activity: Activity?) {
        // a rotation stops and restarts the activity; that's not the app leaving the screen
        changingConfig = activity?.isChangingConfigurations == true
        if (--started == 0 && !changingConfig) client.onAppBackground()
    }

    override fun onActivityCreated(activity: Activity?, savedInstanceState: Bundle?) {}

    override fun onActivityResumed(activity: Activity?) {}

    override fun onActivityPaused(activity: Activity?) {}

    override fun onActivitySaveInstanceState(activity: Activity?, outState: Bundle?) {}

    override fun onActivityDestroyed(activity: Activity?) {}
}

/**
 * Pauses polling while the app is in the background, refreshes when it comes back, and sends queued events when it
 * leaves the screen. Call once, from `Application.onCreate()`. Returns a function that unbinds it.
 */
public fun RolloutlabClient.bindToLifecycle(application: Application): () -> Unit {
    val tracker = ForegroundTracker(this)
    application.registerActivityLifecycleCallbacks(tracker)
    return { application.unregisterActivityLifecycleCallbacks(tracker) }
}
