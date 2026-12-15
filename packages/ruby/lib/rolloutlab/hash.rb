# frozen_string_literal: true

module Rolloutlab
  # Deterministic bucketing, identical to `packages/core/src/hash.ts`.
  #
  # 32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's fmix32
  # finaliser. Ruby strings are usually UTF-8, so they are converted to UTF-16 first: this is what
  # makes non-ASCII keys bucket the same way in every SDK.
  module Hashing
    MASK = 0xffffffff
    FNV_PRIME = 0x01000193

    module_function

    # The UTF-16 code units of a string.
    def utf16_units(input)
      s = input.to_s
      s = s.dup.force_encoding(Encoding::UTF_8) if s.encoding == Encoding::BINARY
      s = s.scrub unless s.valid_encoding?
      s.encode(Encoding::UTF_16LE).unpack("v*")
    rescue EncodingError
      s.to_s.b.unpack("C*")
    end

    # 32-bit unsigned hash of a string.
    def hash32(input)
      h = 0x811c9dc5
      utf16_units(input).each do |c|
        h ^= c & 0xff
        h = (h * FNV_PRIME) & MASK
        h ^= c >> 8
        h = (h * FNV_PRIME) & MASK
      end
      h ^= h >> 16
      h = (h * 0x85ebca6b) & MASK
      h ^= h >> 13
      h = (h * 0xc2b2ae35) & MASK
      h ^= h >> 16
      h
    end

    # A bucket in [0, 1) for a bucket value under a seed.
    def bucket(seed, bucket_value)
      hash32("#{seed}:#{bucket_value}") / 4_294_967_296.0
    end
  end
end
