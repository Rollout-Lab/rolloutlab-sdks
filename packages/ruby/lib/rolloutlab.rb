# frozen_string_literal: true

require "json"
require_relative "rolloutlab/version"
require_relative "rolloutlab/js"
require_relative "rolloutlab/hash"
require_relative "rolloutlab/types"
require_relative "rolloutlab/evaluate"
require_relative "rolloutlab/transport"
require_relative "rolloutlab/client"

# Rollout Lab feature flags and experiments for Ruby. See https://rolloutlab.dev/docs/ruby/
#
#   Rolloutlab.configure do |c|
#     c.sdk_key = ENV["ROLLOUTLAB_SERVER_KEY"]
#   end
#
#   Rolloutlab.enabled?("checkout.one-page", context: { key: user.id, plan: user.plan })
#
# Or create your own Rolloutlab::Client and keep it wherever you like.
module Rolloutlab
  # Options for the shared client. Same names as Rolloutlab::Client.new.
  class Config
    attr_accessor :sdk_key, :base_url, :mode, :context, :poll_interval, :flush_interval,
                  :bootstrap, :expose_all, :on_error, :http

    def initialize
      @base_url = Client::DEFAULT_BASE_URL
      @poll_interval = 30
      @flush_interval = 5
      @expose_all = false
    end

    def to_h
      { sdk_key: sdk_key, base_url: base_url, mode: mode, context: context, poll_interval: poll_interval,
        flush_interval: flush_interval, bootstrap: bootstrap, expose_all: expose_all, on_error: on_error, http: http }
    end
  end

  @lock = Mutex.new
  @config = nil
  @client = nil
  @at_exit = false

  class << self
    # Sets up the shared client. Call it once, e.g. in config/initializers/rolloutlab.rb. The client
    # starts on first use and is closed (queued events sent) when the process exits.
    def configure
      config = Config.new
      yield config
      old = @lock.synchronize do
        prev = @client
        @config = config
        @client = nil
        prev
      end
      old&.close
      config
    end

    # The shared client. Raises if Rolloutlab.configure hasn't been called.
    def client
      @lock.synchronize do
        return @client if @client
        raise Error, "call Rolloutlab.configure first" unless @config

        unless @at_exit
          @at_exit = true
          at_exit { Rolloutlab.shutdown }
        end
        @client = Client.new(**@config.to_h)
      end
    end

    # Closes the shared client, sending queued events.
    def shutdown
      c = @lock.synchronize { @client }
      c&.close
    end

    # Restarts the shared client's background thread after a fork, if it's running.
    def after_fork
      c = @lock.synchronize { @client }
      c&.after_fork
    end

    def enabled?(key, context: nil) = client.enabled?(key, context: context)
    def bool(key, fallback, context: nil) = client.bool(key, fallback, context: context)
    def string(key, fallback, context: nil) = client.string(key, fallback, context: context)
    def number(key, fallback, context: nil) = client.number(key, fallback, context: context)
    def json(key, fallback, context: nil) = client.json(key, fallback, context: context)
    def variation(key, fallback = nil, context: nil) = client.variation(key, fallback, context: context)
    def detail(key, fallback = nil, context: nil) = client.detail(key, fallback, context: context)
    def all(context: nil) = client.all(context: context)
    def track(metric, value = nil, context: nil) = client.track(metric, value, context: context)
  end
end

require_relative "rolloutlab/railtie" if defined?(::Rails::Railtie)
