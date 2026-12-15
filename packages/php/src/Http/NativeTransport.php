<?php

declare(strict_types=1);

namespace RolloutLab\Http;

use RolloutLab\RolloutLabException;

/** The default transport: curl when the extension is loaded, PHP streams otherwise. No dependencies. */
final class NativeTransport implements Transport
{
    public function send(string $method, string $url, array $headers, ?string $body, float $timeout): Response
    {
        return function_exists('curl_init')
            ? $this->curl($method, $url, $headers, $body, $timeout)
            : $this->stream($method, $url, $headers, $body, $timeout);
    }

    /** @param array<string, string> $headers */
    private function curl(string $method, string $url, array $headers, ?string $body, float $timeout): Response
    {
        $ch = curl_init($url);
        $out = [];
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => array_map(static fn ($k, $v) => "$k: $v", array_keys($headers), $headers),
            CURLOPT_TIMEOUT_MS => (int) ($timeout * 1000),
            CURLOPT_CONNECTTIMEOUT_MS => (int) (min($timeout, 2.0) * 1000),
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_ENCODING => '',
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$out): int {
                $p = strpos($line, ':');
                if ($p !== false) {
                    $out[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
                }
                return strlen($line);
            },
        ]);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $res = curl_exec($ch);
        if ($res === false) {
            $err = curl_error($ch);
            curl_close($ch);
            throw new RolloutLabException("$method $url failed: $err");
        }
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        return new Response($status, (string) $res, $out);
    }

    /** @param array<string, string> $headers */
    private function stream(string $method, string $url, array $headers, ?string $body, float $timeout): Response
    {
        $ctx = stream_context_create(['http' => [
            'method' => $method,
            'header' => implode("\r\n", array_map(static fn ($k, $v) => "$k: $v", array_keys($headers), $headers)),
            'content' => $body ?? '',
            'timeout' => $timeout,
            'ignore_errors' => true,
            'follow_location' => 0,
        ]]);
        $res = @file_get_contents($url, false, $ctx);
        $lines = function_exists('http_get_last_response_headers')
            ? (http_get_last_response_headers() ?? [])
            : (isset($http_response_header) ? $http_response_header : []);
        if ($res === false && $lines === []) {
            throw new RolloutLabException("$method $url failed: " . (error_get_last()['message'] ?? 'no response'));
        }
        $status = 0;
        $out = [];
        foreach ($lines as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m)) {
                $status = (int) $m[1];
                $out = [];
            } elseif (($p = strpos($line, ':')) !== false) {
                $out[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
            }
        }
        return new Response($status, (string) $res, $out);
    }
}
