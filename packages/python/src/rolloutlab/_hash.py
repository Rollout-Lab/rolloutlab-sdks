"""Deterministic bucketing, identical to ``packages/core/src/hash.ts``.

32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's fmix32
finaliser. Python strings are code points, so the input is encoded as UTF-16LE first: characters
outside the BMP become surrogate pairs, exactly as JavaScript sees them.
"""

from __future__ import annotations

_MASK = 0xFFFFFFFF


def hash32(value: str) -> int:
    """32-bit unsigned hash of ``value``."""
    h = 0x811C9DC5
    # "surrogatepass" keeps lone surrogates (valid in JS strings) instead of raising.
    for byte in value.encode("utf-16-le", "surrogatepass"):
        h ^= byte
        h = (h * 0x01000193) & _MASK
    h ^= h >> 16
    h = (h * 0x85EBCA6B) & _MASK
    h ^= h >> 13
    h = (h * 0xC2B2AE35) & _MASK
    h ^= h >> 16
    return h


def bucket(seed: str, bucket_value: str) -> float:
    """A bucket in [0, 1) for ``bucket_value`` under ``seed``."""
    return hash32(f"{seed}:{bucket_value}") / 4294967296
