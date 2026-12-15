<?php

// Rollout Lab settings for Laravel. Publish with: php artisan vendor:publish --tag=rolloutlab-config

return [
    // Server key (rl_srv_…) for the environment this app runs in. Find it in the dashboard under Settings > SDK keys.
    'sdk_key' => env('ROLLOUTLAB_SERVER_KEY'),

    'base_url' => env('ROLLOUTLAB_URL', 'https://api.rolloutlab.dev'),

    // Seconds the cached ruleset stays fresh before a request re-checks it with the API (a 304 when nothing changed).
    'poll_interval' => (int) env('ROLLOUTLAB_POLL_INTERVAL', 30),

    // Laravel cache store that shares the ruleset between requests (redis, apc, file…). null uses your default
    // store; false keeps it per process.
    'cache_store' => env('ROLLOUTLAB_CACHE_STORE'),

    // Seconds before a request to the API gives up.
    'timeout' => (float) env('ROLLOUTLAB_TIMEOUT', 3),

    // Send an exposure event for every evaluation, not only rollouts and experiments.
    'expose_all' => false,
];
