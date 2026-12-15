# frozen_string_literal: true

# Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts),
# checked in once at packages/dart/test/fixtures/sdk_cases.json and shared by every SDK.
require_relative "test_helper"

class SdkCasesTest < Minitest::Test
  CASES = JSON.parse(File.read(File.expand_path("../../dart/test/fixtures/sdk_cases.json", __dir__)))

  def test_suite_version
    assert_equal 1, CASES["version"]
  end

  CASES["hash"].each_with_index do |c, i|
    define_method("test_hash32_#{i}") do
      assert_equal c["hash32"], Rolloutlab::Hashing.hash32(c["input"]), "hash32(#{c["input"].inspect})"
    end
  end

  CASES["bucket"].each_with_index do |c, i|
    define_method("test_bucket_#{i}") do
      assert_equal c["bucket"].to_f, Rolloutlab::Hashing.bucket(c["seed"], c["value"]), "bucket(#{c["seed"].inspect}, #{c["value"].inspect})"
    end
  end

  CASES["evaluations"].each_with_index do |c, i|
    define_method("test_evaluate_#{i}_#{c["name"].gsub(/\W+/, "_")}") do
      r = Rolloutlab::Evaluator.evaluate(c["flag"], c["context"], c["fallback"])
      actual = { "value" => r.value, "variation" => r.variation, "reason" => r.reason.to_h }
      assert_equal c["expected"], actual, c["name"]
    end
  end
end
