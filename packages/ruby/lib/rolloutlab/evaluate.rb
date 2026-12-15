# frozen_string_literal: true

require_relative "js"
require_relative "hash"
require_relative "types"

module Rolloutlab
  # Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases generated from core
  # (packages/dart/test/fixtures/sdk_cases.json) must keep passing.
  #
  # Flags are evaluated as parsed JSON (the `/sdk/v1/flags` payload, string keys) rather than typed
  # models, so malformed configs behave exactly as they do in core instead of failing to parse.
  module Evaluator
    MISSING = JS::MISSING
    SEMVER = /\Av?(\d+)(?:\.(\d+))?(?:\.(\d+))?/

    class Malformed < StandardError; end

    module_function

    def get(map, key) = map.is_a?(Hash) && map.key?(key) ? map[key] : MISSING

    def attr(ctx, path)
      return ctx[path] if ctx.key?(path)

      # dotted paths: "account.plan"
      cur = ctx
      path.split(".", -1).each do |part|
        if cur.is_a?(Hash) && cur.key?(part)
          cur = cur[part]
        elsif cur.is_a?(Array)
          if part == "length"
            cur = cur.length
          elsif part.match?(/\A(?:0|[1-9]\d*)\z/) && part.to_i < cur.length
            cur = cur[part.to_i]
          else
            return MISSING
          end
        else
          return MISSING
        end
      end
      cur
    end

    def parse_semver(v)
      return nil unless v.is_a?(String)

      m = SEMVER.match(JS.trim(v))
      return nil unless m

      [m[1].to_f, (m[2] || "0").to_f, (m[3] || "0").to_f]
    end

    def cmp_semver(a, b)
      3.times { |i| return a[i] - b[i] if a[i] != b[i] }
      0
    end

    def loose_in?(actual, expected)
      JS.strict_equals?(actual, expected) || JS.string(actual) == JS.string(expected)
    end

    def match_one?(op, actual, expected)
      case op
      when "in" then loose_in?(actual, expected)
      when "notIn" then !loose_in?(actual, expected)
      when "contains" then actual.is_a?(String) && actual.include?(JS.string(expected))
      when "startsWith" then actual.is_a?(String) && actual.start_with?(JS.string(expected))
      when "endsWith" then actual.is_a?(String) && actual.end_with?(JS.string(expected))
      when "matches"
        return false unless actual.is_a?(String)

        re = JS.regexp(JS.string(expected))
        begin
          !re.nil? && re.match?(actual)
        rescue StandardError
          false
        end
      when "lt" then JS.number(actual) < JS.number(expected)
      when "lte" then JS.number(actual) <= JS.number(expected)
      when "gt" then JS.number(actual) > JS.number(expected)
      when "gte" then JS.number(actual) >= JS.number(expected)
      when "semverEq", "semverLt", "semverGt"
        a = parse_semver(actual)
        b = parse_semver(expected)
        return false if a.nil? || b.nil?

        c = cmp_semver(a, b)
        if op == "semverEq" then c.zero?
        elsif op == "semverLt" then c.negative?
        else c.positive?
        end
      when "exists" then !actual.nil? && !JS.missing?(actual)
      else false
      end
    end

    def list(v)
      raise Malformed, "expected a list" unless v.is_a?(Array)

      v
    end

    # Whether one targeting clause matches the context.
    def clause_matches?(clause, ctx)
      raise Malformed, "clause must be an object" unless clause.is_a?(Hash)

      op = clause["op"]
      actual = attr(ctx, JS.string(get(clause, "attribute")))
      result =
        if op == "exists"
          match_one?("exists", actual, nil)
        elsif JS.missing?(actual)
          op == "notIn"
        elsif op == "notIn"
          values = actual.is_a?(Array) ? actual : [actual]
          expected = list(clause["values"])
          values.all? { |a| expected.all? { |v| match_one?("notIn", a, v) } }
        else
          # arrays in context match if any element matches any value
          values = actual.is_a?(Array) ? actual : [actual]
          expected = list(clause["values"])
          values.any? { |a| expected.any? { |v| match_one?(op, a, v) } }
        end
      JS.truthy?(get(clause, "negate")) ? !result : result
    end

    def resolve_serve(serve, flag, ctx)
      raise Malformed, "serve must be an object" unless serve.is_a?(Hash)
      return [serve["variation"], false] if serve.key?("variation")

      rollout = list(serve["rollout"])
      total = rollout.sum(0.0) { |w| JS.max0(get(w, "weight")) }
      return [nil, false] unless total.positive?

      by = serve["bucketBy"].nil? ? "key" : serve["bucketBy"]
      bv = attr(ctx, JS.string(by))
      bucket_value = bv.nil? || JS.missing?(bv) ? JS.string(attr(ctx, "key")) : JS.string(bv)
      seed = [serve["seed"], flag["salt"], flag["key"]].find { |s| !s.nil? }
      b = Hashing.bucket(JS.string(seed.nil? ? MISSING : seed), bucket_value) * total
      acc = 0.0
      rollout.each do |w|
        acc += JS.max0(get(w, "weight"))
        return [get(w, "variation"), true] if b < acc
      end
      [get(rollout.last, "variation"), true]
    end

    def version_of(flag)
      v = get(flag["config"], "version")
      v.is_a?(Numeric) ? v.to_i : nil
    end

    def key_of(flag) = JS.string(get(flag, "key"))

    def result(flag, variation_key, reason, fallback)
      list(flag["variations"]).each do |v|
        vk = get(v, "key")
        next unless JS.strict_equals?(vk, variation_key)

        # A variation with no `value` serves undefined in JS, which JSON turns into null.
        value = get(v, "value")
        return EvalResult.new(
          flag_key: key_of(flag),
          value: JS.missing?(value) ? nil : value,
          variation: vk.is_a?(String) ? vk : JS.string(vk),
          reason: reason,
          version: version_of(flag)
        )
      end
      EvalResult.new(flag_key: key_of(flag), value: fallback, variation: nil,
                     reason: Reason.error("MALFORMED_FLAG"), version: version_of(flag))
    end

    # JS `Object.entries` order: integer-like keys ascending first, then insertion order.
    def entries(hash)
      ints, rest = hash.each_pair.partition do |k, _|
        s = k.to_s
        s.match?(/\A(?:0|[1-9]\d*)\z/) && s.to_i < 4_294_967_295
      end
      ints.sort_by { |k, _| k.to_s.to_i } + rest
    end

    def rule_id(id) = id.nil? || JS.missing?(id) ? nil : JS.string(id)

    # Evaluate one flag (a parsed flag snapshot from `/sdk/v1/flags`) for one context (a Hash with
    # string keys). Pure and never raises: a flag that can't be evaluated returns the fallback with an
    # ERROR / MALFORMED_FLAG reason.
    def evaluate(flag, ctx, fallback = nil)
      return EvalResult.new(flag_key: "", value: fallback, variation: nil, reason: Reason.error("FLAG_NOT_FOUND")) if flag.nil?

      begin
        cfg = flag["config"]
        raise Malformed, "missing config" unless cfg.is_a?(Hash)
        return result(flag, get(cfg, "offVariation"), Reason.new(kind: "OFF"), fallback) unless JS.truthy?(get(cfg, "enabled"))

        targets = cfg["targets"]
        unless targets.nil?
          raise Malformed, "targets must be an object" unless targets.is_a?(Hash)

          key = attr(ctx, "key")
          entries(targets).each do |variation, keys|
            return result(flag, variation, Reason.new(kind: "TARGET_MATCH"), fallback) if list(keys).any? { |k| JS.strict_equals?(k, key) }
          end
        end

        rules = cfg["rules"]
        unless rules.nil?
          list(rules).each do |rule|
            raise Malformed, "rule must be an object" unless rule.is_a?(Hash)
            next unless list(rule["clauses"]).all? { |c| clause_matches?(c, ctx) }

            variation, in_rollout = resolve_serve(rule["serve"], flag, ctx)
            reason = Reason.new(kind: "RULE_MATCH", rule_id: rule_id(get(rule, "id")), in_rollout: in_rollout)
            return result(flag, variation, reason, fallback)
          end
        end

        variation, in_rollout = resolve_serve(cfg["fallthrough"], flag, ctx)
        result(flag, variation, Reason.new(kind: "FALLTHROUGH", in_rollout: in_rollout), fallback)
      rescue StandardError
        EvalResult.new(flag_key: flag.is_a?(Hash) && flag["key"].is_a?(String) ? flag["key"] : "",
                       value: fallback, variation: nil, reason: Reason.error("MALFORMED_FLAG"))
      end
    end
  end
end
