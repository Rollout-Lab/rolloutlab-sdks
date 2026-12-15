namespace RolloutLab
{
    /// <summary>
    /// Deterministic bucketing, a port of <c>packages/core/src/hash.ts</c>. The same (seed, flag, context) gives the
    /// same bucket in every Rollout Lab SDK, so servers, browsers and apps always agree.
    /// </summary>
    /// <remarks>32-bit FNV-1a over UTF-16 code units (low byte, then high byte), then murmur3's fmix32.
    /// .NET strings are already UTF-16, so each <c>char</c> is one code unit.</remarks>
    public static class Hashing
    {
        /// <summary>The 32-bit hash of <paramref name="input"/>.</summary>
        public static uint Hash32(string input)
        {
            unchecked
            {
                uint h = 0x811c9dc5;
                foreach (var ch in input)
                {
                    uint c = ch;
                    h ^= c & 0xff;
                    h *= 0x01000193;
                    h ^= c >> 8;
                    h *= 0x01000193;
                }
                h ^= h >> 16;
                h *= 0x85ebca6b;
                h ^= h >> 13;
                h *= 0xc2b2ae35;
                h ^= h >> 16;
                return h;
            }
        }

        /// <summary>A bucket in [0, 1) for <paramref name="bucketValue"/> under <paramref name="seed"/>.</summary>
        public static double Bucket(string seed, string bucketValue) => Hash32(seed + ":" + bucketValue) / 4294967296.0;
    }
}
