/// Deterministic bucketing, identical to `packages/core/src/hash.ts`.
///
/// 32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's
/// fmix32 finaliser. Dart strings are UTF-16, so `codeUnitAt` gives the same units as JS.
/// The arithmetic stays below 2^53 so results are identical on the VM and on the web.
library;

int _imul(int a, int b) {
  final aLo = a & 0xffff, aHi = (a >> 16) & 0xffff;
  final bLo = b & 0xffff, bHi = (b >> 16) & 0xffff;
  return (aLo * bLo + ((((aHi * bLo + aLo * bHi) & 0xffff) * 0x10000))) & 0xffffffff;
}

/// 32-bit unsigned hash of [input].
int hash32(String input) {
  var h = 0x811c9dc5;
  for (var i = 0; i < input.length; i++) {
    final c = input.codeUnitAt(i);
    h ^= c & 0xff;
    h = _imul(h, 0x01000193);
    h ^= c >> 8;
    h = _imul(h, 0x01000193);
  }
  h ^= h >> 16;
  h = _imul(h, 0x85ebca6b);
  h ^= h >> 13;
  h = _imul(h, 0xc2b2ae35);
  h ^= h >> 16;
  return h & 0xffffffff;
}

/// A bucket in [0, 1) for [bucketValue] under [seed].
double bucket(String seed, String bucketValue) => hash32('$seed:$bucketValue') / 4294967296;
