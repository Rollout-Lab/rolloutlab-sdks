/**
 * Deterministic bucketing. Same (seed, flag, context) → same bucket on every
 * platform, so server, browser and mobile SDKs always agree.
 *
 * Uses 32-bit FNV-1a followed by murmur3's fmix32 finaliser for avalanche.
 */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    // hash UTF-16 code units as two bytes so non-ASCII keys are stable across runtimes
    h ^= c & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= c >>> 8;
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Returns a bucket in [0, 1). */
export function bucket(seed: string, bucketValue: string): number {
  return hash32(`${seed}:${bucketValue}`) / 0x100000000;
}
