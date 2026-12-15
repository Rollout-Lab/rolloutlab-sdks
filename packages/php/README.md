# Rollout Lab for PHP

Feature flags and experiments for PHP 8.1+, Laravel, Symfony and WordPress, from [Rollout Lab](https://rolloutlab.dev).

```sh
composer require rolloutlab/rolloutlab
```

```php
use RolloutLab\Client;

$flags = new Client(getenv('ROLLOUTLAB_SERVER_KEY'));

$user = ['key' => $userId, 'plan' => 'pro', 'country' => 'DE'];

if ($flags->isEnabled('checkout.one-page', $user)) {
    // new checkout
}
$layout = $flags->string('pricing.layout', 'classic', $user);
$flags->track('checkout.completed', 49, $user); // for experiments
```

- **Fast:** flags are evaluated in your process. The ruleset is cached between requests (a file by default, or any
  PSR-16 cache such as Redis or APCu) and re-checked with `If-None-Match` every 30 seconds.
- **Safe:** reads never throw. You get your fallback, and `detail()` tells you why. If the API is down, the last
  ruleset keeps serving.
- **No dependencies:** curl or PHP streams by default, or your own PSR-18 client.
- **Events at the end:** exposures and conversions are sent once per request, after the response on PHP-FPM.
- **Laravel and Symfony:** a service provider with a `RolloutLab` facade and `@flag` Blade directive, and a Symfony
  bundle.
- **Same answers everywhere:** bucketing and targeting match every other Rollout Lab SDK, tested against shared cases.

## Laravel

Add `ROLLOUTLAB_SERVER_KEY=rl_srv_…` to `.env`. The package registers itself:

```php
use RolloutLab\Laravel\Facades\RolloutLab;

RolloutLab::isEnabled('checkout.one-page', ['key' => (string) auth()->id()]);
```

## Symfony

Add `RolloutLab\Symfony\RolloutLabBundle::class => ['all' => true]` to `config/bundles.php`, then:

```yaml
# config/packages/rolloutlab.yaml
rolloutlab:
    sdk_key: '%env(ROLLOUTLAB_SERVER_KEY)%'
```

and autowire `RolloutLab\Client`.

## Docs

Full guide, options and testing tips: https://rolloutlab.dev/docs/php/

## Develop

```sh
composer update
vendor/bin/phpunit
```

## License

MIT. See [LICENSE](LICENSE).
