# frozen_string_literal: true

require "json"
require "monitor"
require_relative "evaluate"
require_relative "transport"
require_relative "version"

module Rolloutlab
  # Feature flag client for Ruby apps: Rails, Sinatra, Sidekiq, scripts.
  #
  # Create one per process and reuse it. It's thread-safe, polls in a background thread that never
  # keeps the process alive, and restarts that thread in a forked child (Puma, Unicorn, Sidekiq Swarm).
  # Flag reads never raise: on any problem they return the fallback, and #detail tells you why.
  #
  #   flags = Rolloutlab::Client.new(sdk_key: ENV.fetch("ROLLOUTLAB_SERVER_KEY"))
  #   flags.enabled?("checkout.one-page", context: { key: user.id, plan: user.plan })
  class Client
    DEFAULT_BASE_URL = "https://api.rolloutlab.dev"
    MAX_BATCH = 1_000
    MAX_QUEUE = 5_000
    MAX_SEEN = 50_000

    # Server key (`rl_srv_…`) for local evaluation, or client key (`rl_cli_…`) for remote evaluation.
    attr_reader :sdk_key
    # API base URL.
    attr_reader :base_url
    # :local (download the ruleset and evaluate in-process) or :remote (the API evaluates).
    attr_reader :mode
    # Seconds between flag refreshes (0 turns polling off) and between event flushes.
    attr_reader :poll_interval, :flush_interval

    # sdk_key::        required. `rl_srv_…` keys default to :local mode, anything else to :remote.
    # base_url::       default https://api.rolloutlab.dev
    # mode::           :local or :remote
    # context::        default context. Server apps usually pass one per call instead.
    # poll_interval::  seconds, default 30. 0 turns polling off.
    # flush_interval:: seconds, default 5. 0 turns the flush timer off (call #flush yourself).
    # bootstrap::      values served until the first fetch completes, and for flags that error.
    # expose_all::     send an exposure for every evaluation, not only rollouts. Default false.
    # on_error::       called with network and parsing errors. Flag reads never raise.
    # http::           custom HTTP client, see NetHttpTransport.
    def initialize(sdk_key:, base_url: DEFAULT_BASE_URL, mode: nil, context: nil, poll_interval: 30,
                   flush_interval: 5, bootstrap: nil, expose_all: false, on_error: nil, http: nil)
      raise ArgumentError, "sdk_key is required" if sdk_key.nil? || sdk_key.to_s.empty?

      @sdk_key = sdk_key.to_s
      @base_url = base_url.to_s.sub(%r{/\z}, "")
      @mode = (mode || (@sdk_key.start_with?("rl_srv_") ? :local : :remote)).to_sym
      raise ArgumentError, "mode must be :local or :remote" unless %i[local remote].include?(@mode)

      @context = context.nil? ? nil : Client.normalize(context)
      @poll_interval = poll_interval.to_f
      @flush_interval = flush_interval.to_f
      @bootstrap = Client.normalize(bootstrap || {})
      @expose_all = expose_all
      @on_error = on_error
      @http = http || NetHttpTransport.new

      @lock = Monitor.new
      @ruleset = {}
      @remote = {}
      @etag = nil
      @queue = []
      @seen = {}
      @served = Hash.new(0)
      @listeners = []
      @closed = false
      @ready = false
      @ready_cv = @lock.new_cond
      start
    end

    # Turns symbol keys (and symbol values) into strings, recursively, so `{ key: "u1", plan: :pro }`
    # works the same as `{ "key" => "u1", "plan" => "pro" }`.
    def self.normalize(value)
      case value
      when Hash then value.each_with_object({}) { |(k, v), h| h[k.to_s] = normalize(v) }
      when Array then value.map { |v| normalize(v) }
      when Symbol then value.to_s
      else value
      end
    end

    # The current default context.
    def context = @lock.synchronize { @context }

    # Waits for the first fetch, whether it succeeds or fails. Returns true once it has finished,
    # or false if `timeout` seconds pass first. Never raises.
    def ready(timeout: nil)
      check_fork
      deadline = timeout && (monotonic + timeout)
      @lock.synchronize do
        until @ready
          remaining = deadline && (deadline - monotonic)
          return false if remaining && remaining <= 0

          @ready_cv.wait(remaining)
        end
      end
      true
    end

    def ready? = @lock.synchronize { @ready }

    # Calls the block with the keys whose values changed after each fetch. Returns a Proc that
    # removes the listener.
    def on_change(&block)
      raise ArgumentError, "on_change needs a block" unless block

      @lock.synchronize { @listeners << block }
      -> { @lock.synchronize { @listeners.delete(block) } }
    end

    # Re-fetch flags now. Raises Rolloutlab::Error on network errors (the poller reports them to
    # on_error instead).
    def refresh
      return if closed?

      @mode == :local ? refresh_local : refresh_remote
    end

    # Switch the default context, e.g. per job or after sign-in. In remote mode this re-fetches.
    def identify(context)
      @lock.synchronize { @context = Client.normalize(context) }
      refresh if @mode == :remote
    end

    # Full evaluation result (Rolloutlab::EvalResult) with the variation and reason.
    def detail(key, fallback = nil, context: nil)
      check_fork
      key = key.to_s
      ctx = context.nil? ? self.context : Client.normalize(context)
      r = evaluate_one(key, fallback, ctx)
      bootstrap = @bootstrap
      r = r.dup.tap { |x| x.value = bootstrap[key] } if r.reason.error? && bootstrap.key?(key)
      if !r.reason.error? && !fallback.nil? && JS.typeof(fallback) != JS.typeof(r.value)
        r = r.dup.tap do |x|
          x.value = fallback
          x.reason = Reason.error("WRONG_TYPE")
        end
      end
      record_exposure(key, r, JS.string(ctx.fetch("key", JS::MISSING))) if ctx && r.variation && !r.variation.empty?
      r.flag_key = key
      r
    rescue StandardError => e
      report(e)
      EvalResult.new(flag_key: key.to_s, value: fallback, variation: nil, reason: Reason.error("MALFORMED_FLAG"))
    end

    # The flag's value, or `fallback` if it's missing, not loaded or of another type.
    def variation(key, fallback = nil, context: nil)
      detail(key, fallback, context: context).value
    end

    # True only if the flag exists and serves `true`.
    def enabled?(key, context: nil) = bool(key, false, context: context)
    alias is_enabled enabled?

    # A boolean flag's value.
    def bool(key, fallback, context: nil)
      v = variation(key, fallback, context: context)
      v == true || v == false ? v : fallback
    end

    # A string flag's value.
    def string(key, fallback, context: nil)
      v = variation(key, fallback, context: context)
      v.is_a?(String) ? v : fallback
    end

    # A number flag's value (Integer or Float, as sent).
    def number(key, fallback, context: nil)
      v = variation(key, fallback, context: context)
      v.is_a?(Numeric) ? v : fallback
    end

    # A JSON flag's value: a Hash (string keys) or an Array.
    def json(key, fallback, context: nil)
      v = variation(key, fallback, context: context)
      v.is_a?(Hash) || v.is_a?(Array) ? v : fallback
    end

    # Every flag's value for the context (local mode) or the current context (remote mode).
    def all(context: nil)
      check_fork
      if @mode == :remote
        return @lock.synchronize { @remote.transform_values(&:value) }
      end

      ctx = context.nil? ? self.context : Client.normalize(context)
      return {} if ctx.nil?

      flags = @lock.synchronize { @ruleset.values }
      flags.to_h { |f| [f["key"], Evaluator.evaluate(f, ctx).value] }
    end

    # Record a conversion or metric event for experiments.
    def track(metric, value = nil, context: nil)
      check_fork
      ctx = context.nil? ? self.context : Client.normalize(context)
      return if ctx.nil?

      event = { "type" => "track", "metric" => metric.to_s }
      event["value"] = value unless value.nil?
      event["contextKey"] = JS.string(ctx.fetch("key", JS::MISSING))
      event["ts"] = now_ms
      @lock.synchronize { @queue << event }
      nil
    end

    # Send queued events now. Raises Rolloutlab::Error if the request fails (the events are queued
    # again, up to 5,000).
    def flush
      loop do
        batch = take_batch
        return if batch.empty?

        begin
          res = request("POST", "/sdk/v1/events", JSON.generate({ "events" => batch }))
          raise Error, "POST /sdk/v1/events failed (#{res.status})" unless res.ok?
        rescue StandardError
          @lock.synchronize do
            room = (MAX_QUEUE - @queue.length).clamp(0, batch.length)
            @queue.unshift(*batch.first(room))
          end
          raise
        end
      end
    end

    # Stops polling and sends queued events. Call it on shutdown (Rolloutlab.configure does this for
    # you with at_exit).
    def close
      threads = @lock.synchronize do
        return if @closed

        @closed = true
        @wake.broadcast
        @threads
      end
      threads.each { |t| t.join(1) unless t == Thread.current }
      begin
        flush
      rescue StandardError => e
        report(e)
      end
      nil
    end

    def closed? = @lock.synchronize { @closed }

    # Restarts the background thread in a forked child and drops events the parent will send.
    # Called for you on the next flag read after a fork; Rails calls it right away.
    def after_fork
      @lock.synchronize do
        return if @pid == Process.pid || @closed

        @queue.clear
        @seen.clear
        @served.clear
        spawn_threads
      end
      nil
    end

    private

    def start
      @lock.synchronize { spawn_threads }
    end

    # Starts the poller (which also makes the first fetch, if none finished yet) and the flusher.
    def spawn_threads
      @wake = @lock.new_cond
      @pid = Process.pid
      first_fetch = !@ready
      @threads = []
      poller = Thread.new do
        if first_fetch
          begin
            refresh
          rescue StandardError => e
            report(e)
          ensure
            @lock.synchronize do
              @ready = true
              @ready_cv.broadcast
            end
          end
        end
        run_every(@poll_interval) { refresh }
      end
      poller.name = "rolloutlab-poller"
      @threads << poller
      @threads << timer("rolloutlab-flusher", @flush_interval) { flush } if @flush_interval.positive?
    end

    def timer(name, interval, &block)
      t = Thread.new { run_every(interval, &block) }
      t.name = name
      t
    end

    # Runs the block every `interval` seconds until the client closes. Threads are not joined at exit,
    # so they never keep the process alive.
    def run_every(interval)
      return unless interval.positive?

      wake = @wake
      loop do
        @lock.synchronize do
          wake.wait(interval) unless @closed
          return if @closed
        end
        begin
          yield
        rescue StandardError => e
          report(e)
        end
      end
    end

    def check_fork
      after_fork if @pid != Process.pid && !closed?
    end

    def headers
      {
        "x-rolloutlab-key" => @sdk_key,
        "content-type" => "application/json",
        "user-agent" => "rolloutlab-ruby/#{VERSION}"
      }
    end

    def request(method, path, body = nil, extra = {})
      req = Request.new(method: method, url: "#{@base_url}#{path}", headers: headers.merge(extra), body: body)
      res = @http.call(req)
      if res.is_a?(Array)
        status, h, b = res
        res = Response.new(status: status.to_i, headers: (h || {}).transform_keys { |k| k.to_s.downcase }, body: b.to_s)
      end
      res
    end

    def refresh_local
      etag = @lock.synchronize { @etag }
      res = request("GET", "/sdk/v1/flags", nil, etag ? { "if-none-match" => etag } : {})
      return if res.status == 304
      raise Error, "GET /sdk/v1/flags failed (#{res.status})" unless res.ok?

      flags = JSON.parse(res.body).fetch("flags")
      raise Error, "GET /sdk/v1/flags returned no flags list" unless flags.is_a?(Array)

      flags = flags.select { |f| f.is_a?(Hash) && f["key"].is_a?(String) }
      changed = @lock.synchronize do
        old = @ruleset
        @ruleset = flags.to_h { |f| [f["key"], f] }
        @etag = res.headers["etag"]
        flags.reject { |f| old.key?(f["key"]) && Evaluator.version_of(old[f["key"]]) == Evaluator.version_of(f) }.map { |f| f["key"] }
      end
      emit(changed)
    end

    def refresh_remote
      ctx = context
      return if ctx.nil?

      res = request("POST", "/sdk/v1/evaluate", JSON.generate({ "context" => ctx }))
      raise Error, "POST /sdk/v1/evaluate failed (#{res.status})" unless res.ok?

      raw = JSON.parse(res.body).fetch("results")
      raise Error, "POST /sdk/v1/evaluate returned no results" unless raw.is_a?(Hash)

      results = raw.select { |_, v| v.is_a?(Hash) }.to_h { |k, v| [k, EvalResult.from_h(k, v)] }
      changed = @lock.synchronize do
        old = @remote
        @remote = results
        results.keys.reject { |k| old.key?(k) && JSON.generate([old[k].value]) == JSON.generate([results[k].value]) }
      end
      emit(changed)
    end

    def emit(keys)
      return if keys.empty?

      listeners = @lock.synchronize { @listeners.dup }
      listeners.each do |l|
        l.call(keys.dup.freeze)
      rescue StandardError => e
        report(e)
      end
    end

    def evaluate_one(key, fallback, ctx)
      if @mode == :local
        return EvalResult.new(flag_key: key, value: fallback, variation: nil, reason: Reason.error("MALFORMED_FLAG")) if ctx.nil?

        flag = @lock.synchronize { @ruleset[key] }
        Evaluator.evaluate(flag, ctx, fallback)
      else
        r = @lock.synchronize { @remote[key] }
        r ? r.dup : EvalResult.new(flag_key: key, value: fallback, variation: nil, reason: Reason.error("FLAG_NOT_FOUND"))
      end
    end

    def record_exposure(flag_key, result, context_key)
      served_key = "#{flag_key}\u0000#{result.variation}"
      @lock.synchronize do
        @served[served_key] += 1
        id = "#{served_key}\u0000#{context_key}"
        return if @seen.key?(id)

        @seen.clear if @seen.size >= MAX_SEEN
        @seen[id] = true
        exposure = @expose_all || result.reason.in_rollout == true
        @queue << {
          "type" => exposure ? "exposure" : "evaluation",
          "flagKey" => flag_key,
          "variation" => result.variation,
          "contextKey" => context_key,
          "ts" => now_ms
        }
      end
    end

    # Moves serve counts into summary events, then takes up to 1,000 events off the queue.
    def take_batch
      @lock.synchronize do
        unless @served.empty?
          ctx_key = @context.nil? ? "sdk" : JS.string(@context.fetch("key", JS::MISSING))
          ts = now_ms
          @served.each do |k, n|
            flag_key, variation = k.split("\u0000", 2)
            @queue << { "type" => "summary", "flagKey" => flag_key, "variation" => variation,
                        "value" => n, "contextKey" => ctx_key, "ts" => ts }
          end
          @served.clear
        end
        @queue.shift(MAX_BATCH)
      end
    end

    def report(error)
      @on_error&.call(error)
    rescue StandardError
      nil
    end

    def now_ms = (Time.now.to_r * 1000).to_i

    def monotonic = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end
end
