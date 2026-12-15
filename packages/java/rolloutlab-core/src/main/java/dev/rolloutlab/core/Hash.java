package dev.rolloutlab.core;

/**
 * Deterministic bucketing, identical to {@code packages/core/src/hash.ts}.
 *
 * <p>32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's fmix32 finaliser. A Java
 * {@code char} is a UTF-16 code unit, like {@code charCodeAt} in JS, so the same key lands in the same bucket in
 * every SDK. Never change the output: every SDK and every running rollout depends on it.
 */
public final class Hash {
  private Hash() {}

  /** 32-bit unsigned hash of {@code input}, as a non-negative {@code long}. */
  public static long hash32(String input) {
    int h = 0x811c9dc5;
    for (int i = 0; i < input.length(); i++) {
      int c = input.charAt(i);
      h ^= c & 0xff;
      h *= 0x01000193;
      h ^= c >>> 8;
      h *= 0x01000193;
    }
    h ^= h >>> 16;
    h *= 0x85ebca6b;
    h ^= h >>> 13;
    h *= 0xc2b2ae35;
    h ^= h >>> 16;
    return h & 0xffffffffL;
  }

  /** A bucket in [0, 1) for {@code bucketValue} under {@code seed}. */
  public static double bucket(String seed, String bucketValue) {
    return hash32(seed + ":" + bucketValue) / 4294967296.0;
  }
}
