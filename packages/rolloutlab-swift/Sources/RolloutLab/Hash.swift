/// Deterministic bucketing, identical to `packages/core/src/hash.ts`, so every SDK puts a user in the same bucket.
///
/// 32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's fmix32 finaliser.
/// Swift strings aren't UTF-16 internally, so this walks `input.utf16` to get the same units as JavaScript.
public func hash32(_ input: String) -> UInt32 {
    var h: UInt32 = 0x811c_9dc5
    for c in input.utf16 {
        h ^= UInt32(c & 0xff)
        h = h &* 0x0100_0193
        h ^= UInt32(c >> 8)
        h = h &* 0x0100_0193
    }
    h ^= h >> 16
    h = h &* 0x85eb_ca6b
    h ^= h >> 13
    h = h &* 0xc2b2_ae35
    h ^= h >> 16
    return h
}

/// A bucket in [0, 1) for `value` under `seed`.
public func bucket(seed: String, value: String) -> Double {
    Double(hash32("\(seed):\(value)")) / 4_294_967_296
}
