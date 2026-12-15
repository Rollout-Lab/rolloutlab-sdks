<?php

declare(strict_types=1);

namespace RolloutLab\Tests;

use PHPUnit\Framework\TestCase;
use RolloutLab\Client;
use RolloutLab\EvalReason;
use RolloutLab\Http\Response;
use RolloutLab\Mode;
use RolloutLab\RolloutLabException;
use RolloutLab\Store\FileStore;
use RolloutLab\Store\MemoryStore;

final class ClientTest extends TestCase
{
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: ?string}> */
    private array $requests = [];
    private float $now = 1_000_000.0;
    /** @var list<Response|\Throwable> Responses to hand out in order; when empty, flags.json / 202. */
    private array $queue = [];
    private string $etag = '"env-1"';

    private static function flags(): array
    {
        return [
            ['key' => 'banner', 'kind' => 'boolean', 'variations' => [['key' => 'on', 'value' => true], ['key' => 'off', 'value' => false]],
             'config' => ['enabled' => true, 'offVariation' => 'off', 'fallthrough' => ['variation' => 'on'], 'version' => 1]],
            ['key' => 'layout', 'kind' => 'string', 'variations' => [['key' => 'a', 'value' => 'classic'], ['key' => 'b', 'value' => 'one-page']],
             'config' => ['enabled' => true, 'offVariation' => 'a', 'version' => 3,
                 'rules' => [['id' => 'paid', 'clauses' => [['attribute' => 'plan', 'op' => 'in', 'values' => ['pro']]], 'serve' => ['variation' => 'b']]],
                 'fallthrough' => ['variation' => 'a']]],
            ['key' => 'split', 'kind' => 'boolean', 'variations' => [['key' => 'on', 'value' => true], ['key' => 'off', 'value' => false]],
             'config' => ['enabled' => true, 'offVariation' => 'off', 'version' => 1,
                 'fallthrough' => ['rollout' => [['variation' => 'on', 'weight' => 50], ['variation' => 'off', 'weight' => 50]]]]],
        ];
    }

    private function client(array $options = []): Client
    {
        return new Client(...($options + [
            'sdkKey' => 'rl_srv_test',
            'baseUrl' => 'https://api.example.test/',
            'cache' => new MemoryStore(),
            'flushOnShutdown' => false,
            'clock' => fn () => $this->now,
            'transport' => function (string $method, string $url, array $headers, ?string $body): Response {
                $this->requests[] = compact('method', 'url', 'headers', 'body');
                if ($this->queue !== []) {
                    $next = array_shift($this->queue);
                    if ($next instanceof \Throwable) {
                        throw $next;
                    }
                    return $next;
                }
                if (str_ends_with($url, '/sdk/v1/flags')) {
                    if (($headers['if-none-match'] ?? null) === $this->etag) {
                        return new Response(304);
                    }
                    return new Response(200, json_encode(['flags' => self::flags()]), ['ETag' => $this->etag]);
                }
                return new Response(202, '{"accepted":1}');
            },
        ]));
    }

    private function requestsTo(string $path): array
    {
        return array_values(array_filter($this->requests, static fn ($r) => str_ends_with($r['url'], $path)));
    }

    public function testEvaluatesLocallyWithReasons(): void
    {
        $c = $this->client();
        self::assertSame(Mode::Local, $c->mode);
        $c->ready();
        self::assertTrue($c->isReady());
        self::assertTrue($c->isEnabled('banner', ['key' => 'u1']));
        self::assertSame('one-page', $c->string('layout', 'classic', ['key' => 'u1', 'plan' => 'pro']));
        self::assertSame('classic', $c->string('layout', 'classic', ['key' => 'u1', 'plan' => 'free']));

        $d = $c->detail('layout', 'classic', ['key' => 'u1', 'plan' => 'pro']);
        self::assertSame('b', $d->variation);
        self::assertSame(['kind' => 'RULE_MATCH', 'ruleId' => 'paid', 'inRollout' => false], $d->reason->toArray());
        self::assertSame('RULE_MATCH paid', (string) $d->reason);
        self::assertSame(3, $d->version);

        $r = $this->requests[0];
        self::assertSame('GET', $r['method']);
        self::assertSame('https://api.example.test/sdk/v1/flags', $r['url']);
        self::assertSame('rl_srv_test', $r['headers']['x-rolloutlab-key']);
        self::assertStringStartsWith('rolloutlab-php/', $r['headers']['user-agent']);
        self::assertCount(1, $this->requestsTo('/sdk/v1/flags'), 'reads within the poll interval do not re-download');
    }

    public function testErrorsReturnTheFallback(): void
    {
        $c = $this->client();
        $missing = $c->detail('nope', 'x', ['key' => 'u1']);
        self::assertSame('x', $missing->value);
        self::assertSame(['kind' => 'ERROR', 'errorKind' => 'FLAG_NOT_FOUND'], $missing->reason->toArray());
        self::assertSame('nope', $missing->flagKey);

        $wrong = $c->detail('banner', 'text', ['key' => 'u1']);
        self::assertSame('text', $wrong->value);
        self::assertSame(EvalReason::WRONG_TYPE, $wrong->reason->errorKind);

        $noContext = $c->detail('banner', false);
        self::assertSame(EvalReason::MALFORMED_FLAG, $noContext->reason->errorKind);

        self::assertSame(7, $c->number('banner', 7, ['key' => 'u1']));
        self::assertSame(['a' => 1], $c->json('banner', ['a' => 1], ['key' => 'u1']));
    }

    public function testBootstrapServesWhenAFlagCantBeEvaluated(): void
    {
        $this->queue = [new Response(500)];
        $errors = [];
        $c = $this->client(['bootstrap' => ['banner' => true], 'onError' => function ($e) use (&$errors) { $errors[] = $e; }]);
        self::assertTrue($c->bool('banner', false, ['key' => 'u1']));
        self::assertCount(1, $errors);
        self::assertInstanceOf(RolloutLabException::class, $errors[0]);
    }

    public function testSharesTheRulesetThroughTheCacheAndRevalidatesWithEtag(): void
    {
        $store = new MemoryStore();
        $this->client(['cache' => $store])->ready();
        self::assertCount(1, $this->requests);

        // A second request (new process) inside the poll interval reads the cache: no network.
        $this->now += 10;
        $second = $this->client(['cache' => $store]);
        self::assertTrue($second->isEnabled('banner', ['key' => 'u1']));
        self::assertCount(1, $this->requests);

        // Once the cached copy is older than 30s, the next request revalidates with If-None-Match and gets a 304.
        $this->now += 25;
        $third = $this->client(['cache' => $store]);
        self::assertTrue($third->isEnabled('banner', ['key' => 'u1']));
        self::assertCount(2, $this->requests);
        self::assertSame('"env-1"', $this->requests[1]['headers']['if-none-match']);

        // ...and that 304 refreshed the cache's timestamp for the requests after it.
        $this->now += 5;
        $this->client(['cache' => $store])->ready();
        self::assertCount(2, $this->requests);
    }

    public function testLongRunningProcessesRecheckAfterThePollInterval(): void
    {
        $changes = [];
        $c = $this->client();
        $c->on('change', function (array $keys) use (&$changes) { $changes[] = $keys; });
        $c->ready();
        self::assertSame([['banner', 'layout', 'split']], $changes);
        $this->now += 31;
        $c->isEnabled('banner', ['key' => 'u1']);
        self::assertCount(2, $this->requestsTo('/sdk/v1/flags'));
        self::assertCount(1, $changes, '304 means nothing changed');
    }

    public function testServesStaleFlagsWhenTheApiIsDownAndBacksOff(): void
    {
        $store = new MemoryStore();
        $this->client(['cache' => $store])->ready();
        $this->now += 60;
        $this->queue = [new RolloutLabException('connection refused')];
        $errors = 0;
        $c = $this->client(['cache' => $store, 'onError' => function () use (&$errors) { $errors++; }]);
        self::assertTrue($c->isEnabled('banner', ['key' => 'u1']), 'stale cached flags are served');
        self::assertSame(1, $errors);

        // Other requests in the next few seconds don't hit the failing API again.
        $this->now += 5;
        self::assertTrue($this->client(['cache' => $store])->isEnabled('banner', ['key' => 'u1']));
        self::assertCount(2, $this->requests);

        // After the retry delay they do.
        $this->now += 6;
        $this->client(['cache' => $store])->ready();
        self::assertCount(3, $this->requests);
    }

    public function testPollIntervalZeroDownloadsOncePerProcess(): void
    {
        $c = $this->client(['pollInterval' => 0]);
        $c->ready();
        $this->now += 3600;
        $c->isEnabled('banner', ['key' => 'u1']);
        self::assertCount(1, $this->requests);
    }

    public function testEventsAreBatchedAndFlushed(): void
    {
        $c = $this->client(['context' => ['key' => 'ctx']]);
        $c->isEnabled('banner', ['key' => 'u1']);
        $c->isEnabled('banner', ['key' => 'u1']);
        $c->isEnabled('split', ['key' => 'u2']);
        $c->track('checkout.completed', 49, ['key' => 'u1']);
        $c->track('signup');
        $c->flush();

        $posts = $this->requestsTo('/sdk/v1/events');
        self::assertCount(1, $posts);
        $events = json_decode($posts[0]['body'], true)['events'];
        $types = array_map(static fn ($e) => $e['type'] . ':' . ($e['flagKey'] ?? $e['metric']) . ':' . $e['contextKey'], $events);
        self::assertSame([
            'evaluation:banner:u1',
            'exposure:split:u2',
            'track:checkout.completed:u1',
            'track:signup:ctx',
            'summary:banner:ctx',
            'summary:split:ctx',
        ], $types);
        self::assertSame(49, $events[2]['value']);
        self::assertArrayNotHasKey('value', $events[3]);
        self::assertSame(2, $events[4]['value']);
        self::assertIsInt($events[0]['ts']);

        $c->flush();
        self::assertCount(1, $this->requestsTo('/sdk/v1/events'), 'nothing left to send');
    }

    public function testFailedFlushKeepsEventsForTheNextTry(): void
    {
        $c = $this->client();
        $c->ready();
        $c->track('m', 1, ['key' => 'u1']);
        $this->queue = [new Response(503)];
        try {
            $c->flush();
            self::fail('flush should throw');
        } catch (RolloutLabException $e) {
            self::assertStringContainsString('503', $e->getMessage());
        }
        $c->close();
        $posts = $this->requestsTo('/sdk/v1/events');
        self::assertCount(2, $posts);
        self::assertSame($posts[0]['body'], $posts[1]['body']);
    }

    public function testRemoteModeAsksTheApi(): void
    {
        $this->queue = [new Response(200, json_encode(['results' => [
            'banner' => ['flagKey' => 'banner', 'value' => true, 'variation' => 'on', 'reason' => ['kind' => 'FALLTHROUGH', 'inRollout' => false]],
        ]]))];
        $c = $this->client(['sdkKey' => 'rl_cli_test', 'context' => ['key' => 'u1', 'plan' => 'pro']]);
        self::assertSame(Mode::Remote, $c->mode);
        self::assertTrue($c->isEnabled('banner'));
        self::assertSame(EvalReason::FLAG_NOT_FOUND, $c->detail('nope', false)->reason->errorKind);
        self::assertSame(['banner' => true], $c->all());
        $r = $this->requests[0];
        self::assertSame('POST', $r['method']);
        self::assertStringEndsWith('/sdk/v1/evaluate', $r['url']);
        self::assertSame(['context' => ['key' => 'u1', 'plan' => 'pro']], json_decode($r['body'], true));
    }

    public function testAllEvaluatesEveryFlag(): void
    {
        $all = $this->client()->all(['key' => 'u1', 'plan' => 'pro']);
        self::assertSame(['banner', 'layout', 'split'], array_keys($all));
        self::assertSame('one-page', $all['layout']);
    }

    public function testFileStoreRoundTrip(): void
    {
        $dir = sys_get_temp_dir() . '/rolloutlab-test-' . bin2hex(random_bytes(4));
        $store = new FileStore($dir);
        self::assertNull($store->get('k'));
        $store->set('rolloutlab.ruleset.abc', '{"x":1}', 60);
        self::assertSame('{"x":1}', $store->get('rolloutlab.ruleset.abc'));
        $store->set('expired', 'v', -1);
        self::assertNull($store->get('expired'));

        $this->client(['cache' => $store])->ready();
        $this->client(['cache' => $store])->ready();
        self::assertCount(1, $this->requests, 'the second client read the file');
        array_map('unlink', glob("$dir/*"));
        rmdir($dir);
    }

    public function testPsr16CacheIsAccepted(): void
    {
        $psr = new class implements \Psr\SimpleCache\CacheInterface {
            public array $data = [];
            public function get(string $key, mixed $default = null): mixed { return $this->data[$key] ?? $default; }
            public function set(string $key, mixed $value, null|int|\DateInterval $ttl = null): bool { $this->data[$key] = $value; return true; }
            public function delete(string $key): bool { unset($this->data[$key]); return true; }
            public function clear(): bool { $this->data = []; return true; }
            public function getMultiple(iterable $keys, mixed $default = null): iterable { return []; }
            public function setMultiple(iterable $values, null|int|\DateInterval $ttl = null): bool { return true; }
            public function deleteMultiple(iterable $keys): bool { return true; }
            public function has(string $key): bool { return isset($this->data[$key]); }
        };
        $this->client(['cache' => $psr])->ready();
        self::assertCount(1, $psr->data);
        self::assertMatchesRegularExpression('/^rolloutlab\.ruleset\.[0-9a-f]{32}$/', array_key_first($psr->data));
    }
}
