<?php

declare(strict_types=1);

namespace RolloutLab\Store;

/**
 * Keeps the ruleset in a file, shared by every request on the machine. The default when you don't pass a cache:
 * it needs nothing installed, which suits shared hosting and WordPress. Writes are atomic (write, then rename).
 */
final class FileStore implements Store
{
    private readonly string $dir;

    /** @param string|null $dir Defaults to `rolloutlab` in the system temp folder. */
    public function __construct(?string $dir = null)
    {
        $this->dir = rtrim($dir ?? sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'rolloutlab', '/\\');
    }

    public function get(string $key): ?string
    {
        $file = $this->path($key);
        $raw = @file_get_contents($file);
        if ($raw === false) {
            return null;
        }
        $nl = strpos($raw, "\n");
        if ($nl === false || (int) substr($raw, 0, $nl) < time()) {
            return null;
        }
        return substr($raw, $nl + 1);
    }

    public function set(string $key, string $value, int $ttl): void
    {
        if (!is_dir($this->dir) && !@mkdir($this->dir, 0700, true) && !is_dir($this->dir)) {
            throw new \RuntimeException("rolloutlab: can't create cache folder {$this->dir}");
        }
        $file = $this->path($key);
        $tmp = $file . '.' . bin2hex(random_bytes(6)) . '.tmp';
        if (@file_put_contents($tmp, (time() + $ttl) . "\n" . $value) === false || !@rename($tmp, $file)) {
            @unlink($tmp);
            throw new \RuntimeException("rolloutlab: can't write cache file $file");
        }
    }

    private function path(string $key): string
    {
        return $this->dir . DIRECTORY_SEPARATOR . preg_replace('/[^A-Za-z0-9._-]/', '_', $key) . '.cache';
    }
}
