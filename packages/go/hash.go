package rolloutlab

import "unicode/utf16"

// Hash32 is the deterministic bucketing hash shared by every Rollout Lab SDK
// (packages/core/src/hash.ts). Never change its output.
//
// It is 32-bit FNV-1a over the string's UTF-16 code units (low byte, then high byte),
// followed by murmur3's fmix32 finaliser. Go strings are UTF-8, so the input is converted
// to UTF-16 first: hashing the UTF-8 bytes would put non-ASCII keys in different buckets
// than the JavaScript, Dart and other SDKs.
func Hash32(input string) uint32 {
	h := uint32(0x811c9dc5)
	for _, c := range utf16.Encode([]rune(input)) {
		h ^= uint32(c & 0xff)
		h *= 0x01000193
		h ^= uint32(c >> 8)
		h *= 0x01000193
	}
	h ^= h >> 16
	h *= 0x85ebca6b
	h ^= h >> 13
	h *= 0xc2b2ae35
	h ^= h >> 16
	return h
}

// Bucket returns a stable number in [0, 1) for bucketValue under seed.
func Bucket(seed, bucketValue string) float64 {
	return float64(Hash32(seed+":"+bucketValue)) / 4294967296
}
