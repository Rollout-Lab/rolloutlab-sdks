<?php

declare(strict_types=1);

namespace RolloutLab\Tests;

use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7\Response as Psr7Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;
use RolloutLab\Client;
use RolloutLab\Http\NativeTransport;
use RolloutLab\Http\Psr18Transport;
use RolloutLab\RolloutLabException;

final class TransportTest extends TestCase
{
    /** @var resource|null */
    private static $server = null;
    private static string $url = '';

    public static function setUpBeforeClass(): void
    {
        $port = random_int(20000, 40000);
        self::$server = proc_open(
            [PHP_BINARY, '-S', "127.0.0.1:$port", __DIR__ . '/server/router.php'],
            [0 => ['pipe', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
        );
        self::$url = "http://127.0.0.1:$port";
        for ($i = 0; $i < 50; $i++) {
            $s = @fsockopen('127.0.0.1', $port);
            if ($s) {
                fclose($s);
                return;
            }
            usleep(100_000);
        }
    }

    public static function tearDownAfterClass(): void
    {
        if (self::$server) {
            proc_terminate(self::$server);
            proc_close(self::$server);
        }
    }

    public static function modes(): iterable
    {
        yield 'curl' => ['curl'];
        yield 'streams' => ['stream'];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('modes')]
    public function testNativeTransport(string $mode): void
    {
        $t = new NativeTransport();
        $send = fn (string $method, string $path, array $headers, ?string $body = null) =>
            (new \ReflectionMethod($t, $mode))->invoke($t, $method, self::$url . $path, $headers, $body, 3.0);

        $res = $send('GET', '/sdk/v1/flags', ['x-rolloutlab-key' => 'rl_srv_test']);
        self::assertSame(200, $res->status);
        self::assertSame('"v1"', $res->header('ETag'));
        self::assertSame('on', json_decode($res->body, true)['flags'][0]['key']);

        self::assertSame(304, $send('GET', '/sdk/v1/flags', ['x-rolloutlab-key' => 'rl_srv_test', 'if-none-match' => '"v1"'])->status);
        self::assertSame(401, $send('GET', '/sdk/v1/flags', ['x-rolloutlab-key' => 'bad'])->status);

        $post = $send('POST', '/sdk/v1/events', ['x-rolloutlab-key' => 'rl_srv_test', 'content-type' => 'application/json'], '{"events":[{},{}]}');
        self::assertSame(202, $post->status);
        self::assertSame('{"accepted":2}', $post->body);
    }

    public function testConnectionErrorsThrow(): void
    {
        $this->expectException(RolloutLabException::class);
        (new NativeTransport())->send('GET', 'http://127.0.0.1:1/sdk/v1/flags', [], null, 1.0);
    }

    public function testClientAgainstALocalServer(): void
    {
        $c = new Client('rl_srv_test', baseUrl: self::$url, cache: false, flushOnShutdown: false);
        self::assertTrue($c->isEnabled('on', ['key' => 'u1']));
        $c->flush();
        $c->close();
    }

    public function testPsr18Transport(): void
    {
        $http = new class implements ClientInterface {
            public ?RequestInterface $last = null;
            public function sendRequest(RequestInterface $request): ResponseInterface
            {
                $this->last = $request;
                return new Psr7Response(200, ['ETag' => '"x"', 'Content-Type' => 'application/json'], '{"flags":[]}');
            }
        };
        $f = new Psr17Factory();
        $res = (new Psr18Transport($http, $f, $f))->send('POST', 'https://api.test/sdk/v1/events', ['x-rolloutlab-key' => 'k'], '{"a":1}', 3.0);
        self::assertSame(200, $res->status);
        self::assertSame('"x"', $res->header('etag'));
        self::assertSame('{"flags":[]}', $res->body);
        self::assertSame('POST', $http->last->getMethod());
        self::assertSame('k', $http->last->getHeaderLine('X-Rolloutlab-Key'));
        self::assertSame('{"a":1}', (string) $http->last->getBody());
    }
}
