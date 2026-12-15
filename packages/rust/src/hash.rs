//! Deterministic bucketing. The same (seed, value) gives the same bucket in every Rollout Lab SDK, so
//! servers, browsers and mobile apps always agree on who is in a rollout.
//!
//! 32-bit FNV-1a over the string's UTF-16 code units (low byte, then high byte), followed by murmur3's
//! fmix32 finaliser. This is a compatibility contract with `@rolloutlab/core`: never change its output.

/// The 32-bit hash used for bucketing.
pub fn hash32(input: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for c in input.encode_utf16() {
        h ^= u32::from(c & 0xff);
        h = h.wrapping_mul(0x0100_0193);
        h ^= u32::from(c >> 8);
        h = h.wrapping_mul(0x0100_0193);
    }
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    h
}

/// A bucket in `[0, 1)` for `bucket_value` (usually the context key) under `seed` (the flag's seed,
/// salt or key).
pub fn bucket(seed: &str, bucket_value: &str) -> f64 {
    f64::from(hash32(&format!("{seed}:{bucket_value}"))) / 4_294_967_296.0
}
