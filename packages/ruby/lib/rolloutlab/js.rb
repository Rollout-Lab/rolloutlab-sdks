# frozen_string_literal: true

module Rolloutlab
  # JavaScript value semantics that evaluation depends on.
  #
  # Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Its operators use JS
  # coercions such as `String(x)` and `Number(x)`, so this module reproduces them for the JSON values a
  # context or flag can hold. Every SDK must give the same answer as core.
  module JS
    # An attribute that is absent, which JS sees as `undefined` (unlike an explicit `null`).
    MISSING = Object.new
    def MISSING.inspect = "undefined"
    def MISSING.to_s = "undefined"
    MISSING.freeze

    MAX_SAFE = 2**53

    module_function

    def missing?(v) = MISSING.equal?(v)

    # JS `String(value)`.
    def string(value)
      case value
      when MISSING then "undefined"
      when nil then "null"
      when String then value
      when true then "true"
      when false then "false"
      when Integer then value.abs <= MAX_SAFE ? value.to_s : number_to_string(value.to_f)
      when Float then number_to_string(value)
      when Symbol then value.to_s
      when Array then value.map { |e| e.nil? || missing?(e) ? "" : string(e) }.join(",")
      else "[object Object]"
      end
    end

    # JS `Number.prototype.toString()`: shortest round-trip digits, with the fixed/exponential
    # switch at 1e21 and 1e-7 that JS uses.
    def number_to_string(d)
      return "NaN" if d.nan?
      return(d.positive? ? "Infinity" : "-Infinity") if d.infinite?
      return "0" if d.zero?

      negative = d.negative?
      # Ruby's Float#to_s yields the shortest digits that round-trip, like JS; only the layout differs.
      s = d.abs.to_s
      exp = 0
      if (e = s.index("e"))
        exp = s[(e + 1)..].to_i
        s = s[0...e]
      end
      int_part, frac = s.split(".", 2)
      frac ||= ""
      frac = "" if frac == "0"
      digits = int_part + frac
      n = int_part.length + exp
      lead = digits.length - digits.sub(/\A0+/, "").length
      digits = digits[lead..]
      n -= lead
      digits = digits.sub(/0+\z/, "")
      return "0" if digits.empty?

      k = digits.length
      out =
        if k <= n && n <= 21
          digits + ("0" * (n - k))
        elsif n.positive? && n <= 21
          "#{digits[0...n]}.#{digits[n..]}"
        elsif n > -6 && n <= 0
          "0.#{"0" * -n}#{digits}"
        else
          e1 = n - 1
          sign = e1.negative? ? "-" : "+"
          k == 1 ? "#{digits}e#{sign}#{e1.abs}" : "#{digits[0]}.#{digits[1..]}e#{sign}#{e1.abs}"
        end
      negative ? "-#{out}" : out
    end

    DECIMAL = /\A[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\z/
    RADIX = /\A0([xXoObB])([0-9a-fA-F]+)\z/
    # What JS `String.prototype.trim` removes (ECMAScript WhiteSpace and LineTerminator).
    JS_SPACE = "\t\n\v\f\r    -     　﻿"
    TRIM = /\A[#{JS_SPACE}]+|[#{JS_SPACE}]+\z/o

    def trim(s) = s.gsub(TRIM, "")

    # JS `Number(value)`, always a Float.
    def number(value)
      case value
      when MISSING then Float::NAN
      when nil, false then 0.0
      when true then 1.0
      when Numeric then value.to_f
      when String
        s = trim(value)
        return 0.0 if s.empty?
        if DECIMAL.match?(s)
          return(s.start_with?("-") ? -Float::INFINITY : Float::INFINITY) if s.end_with?("Infinity")
          return Float(s.sub(/\A([+-]?)\./, '\10.').sub(/\.(?=[eE]|\z)/, ""))
        end
        if (m = RADIX.match(s))
          radix = { "x" => 16, "o" => 8, "b" => 2 }[m[1].downcase]
          digits = m[2]
          valid = radix == 16 || digits.each_char.all? { |c| c.to_i(16) < radix }
          return valid ? digits.to_i(radix).to_f : Float::NAN
        end
        Float::NAN
      when Array then number(string(value))
      else Float::NAN
      end
    end

    # JS `typeof` for JSON values.
    def typeof(value)
      case value
      when MISSING then "undefined"
      when true, false then "boolean"
      when Numeric then "number"
      when String then "string"
      else "object"
      end
    end

    # JS truthiness for JSON values.
    def truthy?(value)
      case value
      when nil, false, MISSING then false
      when Numeric then !(value.zero? || (value.is_a?(Float) && value.nan?))
      when String then !value.empty?
      else true
      end
    end

    # JS `===` for JSON values (objects and arrays compare by identity).
    def strict_equals?(a, b)
      return a == b if a.is_a?(Numeric) && b.is_a?(Numeric)
      return a.equal?(b) if a.nil? || b.nil? || missing?(a) || missing?(b)
      return a == b if (a.is_a?(String) && b.is_a?(String)) || (bool?(a) && bool?(b))

      a.equal?(b)
    end

    def bool?(v) = v == true || v == false

    # JS `Math.max(0, x)` with `Number` coercion (NaN stays NaN).
    def max0(x)
      n = number(x)
      return n if n.nan?

      n.positive? ? n : 0.0
    end

    REGEXP_OPTS = Gem::Version.new(RUBY_VERSION) >= Gem::Version.new("3.2") ? { timeout: 0.1 } : {}.freeze
    @regexps = {}
    @regexp_lock = Mutex.new

    # Compiles a JS regular expression source (no flags) into an equivalent Ruby Regexp.
    # Returns nil if the pattern is invalid. In JS `^` and `$` anchor the whole input, while in Ruby
    # they anchor lines, so they become `\A` and `\z`.
    def regexp(source)
      @regexp_lock.synchronize do
        return @regexps[source] if @regexps.key?(source)
      end
      re = begin
        verbose = $VERBOSE
        $VERBOSE = nil
        Regexp.new(translate_regexp(source), **REGEXP_OPTS)
      rescue RegexpError, ArgumentError, EncodingError
        nil
      ensure
        $VERBOSE = verbose
      end
      @regexp_lock.synchronize do
        @regexps.clear if @regexps.size > 500
        @regexps[source] = re
      end
    end

    def translate_regexp(src)
      out = +""
      i = 0
      in_class = false
      while i < src.length
        c = src[i]
        if c == "\\"
          out << c << (src[i + 1] || "")
          i += 2
          next
        end
        if in_class
          in_class = false if c == "]"
          out << c
        elsif c == "["
          if src[i, 3] == "[^]"
            out << "[\\s\\S]"
            i += 3
            next
          elsif src[i, 2] == "[]"
            out << "(?!)"
            i += 2
            next
          end
          in_class = true
          out << c
          # a "]" right after "[" or "[^" is a literal in Ruby but closes the class in JS; handled above
        elsif c == "^"
          out << "\\A"
        elsif c == "$"
          out << "\\z"
        else
          out << c
        end
        i += 1
      end
      out
    end
  end
end
