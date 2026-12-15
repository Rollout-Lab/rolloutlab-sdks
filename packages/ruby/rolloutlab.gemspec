# frozen_string_literal: true

require_relative "lib/rolloutlab/version"

Gem::Specification.new do |spec|
  spec.name = "rolloutlab"
  spec.version = Rolloutlab::VERSION
  spec.authors = ["Rollout Lab"]
  spec.summary = "Rollout Lab feature flags and experiments for Ruby, Rails and Sidekiq."
  spec.description = "Feature flags, percentage rollouts and A/B/n experiments from Rollout Lab. " \
                     "Evaluates flags in your process with a server key, polls for changes in a " \
                     "background thread, and gives the same answers as every other Rollout Lab SDK."
  spec.homepage = "https://rolloutlab.dev"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.1"

  spec.metadata = {
    "homepage_uri" => "https://rolloutlab.dev",
    "documentation_uri" => "https://rolloutlab.dev/docs/ruby/",
    "source_code_uri" => "https://github.com/Rollout-Lab/rolloutlab-sdks/tree/main/packages/ruby",
    "changelog_uri" => "https://github.com/Rollout-Lab/rolloutlab-sdks/blob/main/packages/ruby/CHANGELOG.md",
    "bug_tracker_uri" => "https://github.com/Rollout-Lab/rolloutlab-sdks/issues",
    "rubygems_mfa_required" => "true"
  }

  spec.files = Dir["lib/**/*.rb"] + %w[README.md CHANGELOG.md LICENSE]
  spec.require_paths = ["lib"]
end
