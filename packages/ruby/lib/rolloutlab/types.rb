# frozen_string_literal: true

module Rolloutlab
  # Why a flag returned the value it did.
  #
  # `kind` is one of "OFF", "TARGET_MATCH", "RULE_MATCH", "FALLTHROUGH" or "ERROR" (the same names
  # every Rollout Lab SDK uses). `error_kind` is "FLAG_NOT_FOUND", "MALFORMED_FLAG" or "WRONG_TYPE"
  # for errors. `rule_id` is the matching rule for RULE_MATCH, and `in_rollout` is true when the value
  # came from a percentage rollout.
  Reason = Struct.new(:kind, :rule_id, :in_rollout, :error_kind, keyword_init: true) do
    def self.error(error_kind) = new(kind: "ERROR", error_kind: error_kind)

    def self.from_h(h)
      return error("MALFORMED_FLAG") unless h.is_a?(Hash)

      kind = %w[OFF TARGET_MATCH RULE_MATCH FALLTHROUGH ERROR].include?(h["kind"]) ? h["kind"] : "ERROR"
      new(kind: kind, rule_id: h["ruleId"], in_rollout: h["inRollout"], error_kind: h["errorKind"])
    end

    def error? = kind == "ERROR"

    # The wire format, as in `@rolloutlab/js`.
    def to_h
      h = { "kind" => kind }
      h["ruleId"] = rule_id unless rule_id.nil?
      h["inRollout"] = in_rollout unless in_rollout.nil?
      h["errorKind"] = error_kind unless error_kind.nil?
      h
    end

    # "RULE_MATCH paid-plans rollout"
    def to_s = [kind, rule_id, in_rollout ? "rollout" : nil].compact.reject { |s| s.to_s.empty? }.join(" ")
  end

  # A flag's value for one context, with the variation and the reason.
  EvalResult = Struct.new(:flag_key, :value, :variation, :reason, :version, keyword_init: true) do
    def self.from_h(key, h)
      new(
        flag_key: h["flagKey"].is_a?(String) ? h["flagKey"] : key,
        value: h["value"],
        variation: h["variation"].is_a?(String) ? h["variation"] : nil,
        reason: Reason.from_h(h["reason"]),
        version: h["version"].is_a?(Numeric) ? h["version"].to_i : nil
      )
    end

    def to_h
      h = { "flagKey" => flag_key, "value" => value, "variation" => variation, "reason" => reason.to_h }
      h["version"] = version unless version.nil?
      h
    end
  end

  # A failed request to the Rollout Lab API. Passed to `on_error`; flag reads never raise it.
  class Error < StandardError; end
end
