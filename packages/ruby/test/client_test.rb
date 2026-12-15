# frozen_string_literal: true

require_relative "test_helper"

class ClientTest < Minitest::Test
  FLAG = {
    "key" => "checkout.one-page", "kind" => "boolean", "salt" => "s",
    "variations" => [{ "key" => "on", "value" => true }, { "key" => "off", "value" => false }],
    "config" => {
      "enabled" => true, "offVariation" => "off", "version" => 1,
      "targets" => { "on" => ["user-vip"] },
      "rules" => [{ "id" => "pro", "clauses" => [{ "attribute" => "plan", "op" => "in", "values" => ["pro"] }],
                    "serve" => { "variation" => "on" } }],
      "fallthrough" => { "variation" => "off" }
    }
  }.freeze

  LAYOUT = {
    "key" => "checkout.layout", "kind" => "string",
    "variations" => [{ "key" => "a", "value" => "classic" }, { "key" => "b", "value" => "one-page" }],
    "config" => {
      "enabled" => true, "offVariation" => "a", "version" => 3,
      "fallthrough" => { "rollout" => [{ "variation" => "a", "weight" => 50 }, { "variation" => "b", "weight" => 50 }] }
    }
  }.freeze

  # A fake API: serves flags, records every request.
  class FakeApi
    attr_reader :requests
    attr_accessor :flags, :etag, :events_status, :results

    def initialize(flags)
      @flags = flags
      @requests = []
      @events_status = 202
      @etag = '"v1"'
      @mutex = Mutex.new
    end

    def call(req)
      @mutex.synchronize { @requests << req }
      case URI(req.url).path
      when "/sdk/v1/flags"
        return [304, {}, ""] if req.headers["if-none-match"] == @etag

        [200, { "ETag" => @etag }, JSON.generate({ "flags" => @flags })]
      when "/sdk/v1/evaluate"
        [200, {}, JSON.generate({ "results" => @results })]
      when "/sdk/v1/events" then [@events_status, {}, ""]
      else [404, {}, ""]
      end
    end

    def events
      @mutex.synchronize { @requests.select { |r| r.url.end_with?("/events") }.flat_map { |r| JSON.parse(r.body)["events"] } }
    end
  end

  def client(api, **opts)
    c = Rolloutlab::Client.new(sdk_key: "rl_srv_test", http: api, poll_interval: 0, flush_interval: 0, **opts)
    @clients << c
    assert c.ready(timeout: 5)
    c
  end

  def setup = @clients = []
  def teardown = @clients.each(&:close)

  def test_local_mode_evaluates_with_reasons
    c = client(FakeApi.new([FLAG, LAYOUT]))
    assert_equal :local, c.mode
    assert c.enabled?("checkout.one-page", context: { key: "u1", plan: "pro" })
    refute c.enabled?("checkout.one-page", context: { "key" => "u1", "plan" => "free" })
    d = c.detail("checkout.one-page", false, context: { key: "u1", plan: :pro })
    assert_equal "RULE_MATCH", d.reason.kind
    assert_equal "pro", d.reason.rule_id
    assert_equal "on", d.variation
    assert_equal "TARGET_MATCH", c.detail("checkout.one-page", false, context: { key: "user-vip" }).reason.kind
    assert_includes %w[classic one-page], c.string("checkout.layout", "x", context: { key: "u1" })
    assert c.detail("checkout.layout", "x", context: { key: "u1" }).reason.in_rollout
  end

  def test_missing_flag_wrong_type_and_no_context
    c = client(FakeApi.new([FLAG]))
    d = c.detail("nope", "fb", context: { key: "u" })
    assert_equal ["fb", "FLAG_NOT_FOUND"], [d.value, d.reason.error_kind]
    d = c.detail("checkout.one-page", "a string", context: { key: "u" })
    assert_equal ["a string", "WRONG_TYPE"], [d.value, d.reason.error_kind]
    assert_equal "x", c.string("checkout.one-page", "x", context: { key: "u" })
    assert_equal 7, c.number("checkout.one-page", 7, context: { key: "u" })
    assert_equal "MALFORMED_FLAG", c.detail("checkout.one-page", false).reason.error_kind
    assert_equal({ "a" => 1 }, c.json("nope", { "a" => 1 }, context: { key: "u" }))
  end

  def test_default_context_and_all
    c = client(FakeApi.new([FLAG, LAYOUT]), context: { key: "user-vip" })
    assert c.enabled?("checkout.one-page")
    all = c.all
    assert_equal true, all["checkout.one-page"]
    assert_includes %w[classic one-page], all["checkout.layout"]
    assert_equal false, c.all(context: { key: "u2" })["checkout.one-page"]
  end

  def test_bootstrap_until_first_fetch_and_on_error
    errors = []
    failing = ->(_req) { raise IOError, "offline" }
    c = client(failing, bootstrap: { "checkout.one-page": true }, on_error: ->(e) { errors << e })
    assert c.enabled?("checkout.one-page", context: { key: "u" })
    assert_equal "FLAG_NOT_FOUND", c.detail("checkout.one-page", false, context: { key: "u" }).reason.error_kind
    assert_kind_of IOError, errors.first
  end

  def test_etag_304_and_change_listener
    api = FakeApi.new([FLAG])
    c = client(api)
    changes = []
    off = c.on_change { |keys| changes << keys }
    c.refresh
    assert_equal '"v1"', api.requests.last.headers["if-none-match"]
    assert_empty changes
    api.flags = [FLAG.merge("config" => FLAG["config"].merge("version" => 2)), LAYOUT]
    api.etag = '"v2"'
    c.refresh
    assert_equal [%w[checkout.one-page checkout.layout]], changes
    off.call
    api.flags = [LAYOUT]
    api.etag = '"v3"'
    c.refresh
    assert_equal 1, changes.length
    refute c.enabled?("checkout.one-page", context: { key: "user-vip" })
    assert_equal "rolloutlab-ruby/#{Rolloutlab::VERSION}", api.requests.last.headers["user-agent"]
    assert_equal "rl_srv_test", api.requests.last.headers["x-rolloutlab-key"]
  end

  def test_events_exposures_summaries_and_track
    api = FakeApi.new([FLAG, LAYOUT])
    c = client(api)
    3.times { c.enabled?("checkout.one-page", context: { key: "u1", plan: "pro" }) }
    c.string("checkout.layout", "x", context: { key: "u1" })
    c.track("checkout.completed", 49, context: { key: "u1" })
    c.flush
    events = api.events
    evaluation = events.find { |e| e["type"] == "evaluation" }
    assert_equal({ "flagKey" => "checkout.one-page", "variation" => "on", "contextKey" => "u1" }, evaluation.slice("flagKey", "variation", "contextKey"))
    assert_equal 1, events.count { |e| e["type"] == "exposure" && e["flagKey"] == "checkout.layout" }
    summary = events.find { |e| e["type"] == "summary" && e["flagKey"] == "checkout.one-page" }
    assert_equal [3, "sdk"], [summary["value"], summary["contextKey"]]
    track = events.find { |e| e["type"] == "track" }
    assert_equal ["checkout.completed", 49, "u1"], track.values_at("metric", "value", "contextKey")
    assert_kind_of Integer, track["ts"]
  end

  def test_events_requeue_on_failure_and_batch_size
    api = FakeApi.new([FLAG])
    c = client(api)
    api.events_status = 500
    2_500.times { |i| c.track("m", context: { key: "u#{i}" }) }
    assert_raises(Rolloutlab::Error) { c.flush }
    api.events_status = 202
    c.flush
    batches = api.requests.select { |r| r.url.end_with?("/events") }.map { |r| JSON.parse(r.body)["events"].length }
    assert_equal [1000, 1000, 1000, 500], batches
  end

  def test_close_flushes_and_stops
    api = FakeApi.new([FLAG])
    c = Rolloutlab::Client.new(sdk_key: "rl_srv_test", http: api, poll_interval: 0.05, flush_interval: 0)
    c.ready(timeout: 5)
    c.track("m", context: { key: "u" })
    c.close
    assert_equal 1, api.events.length
    n = api.requests.length
    sleep 0.15
    assert_equal n, api.requests.length
    assert c.closed?
  end

  def test_polling_thread_refreshes
    api = FakeApi.new([FLAG])
    c = client(api, poll_interval: 0.05)
    api.flags = [FLAG, LAYOUT]
    api.etag = '"v2"'
    deadline = Time.now + 3
    sleep 0.02 until c.all(context: { key: "u" }).key?("checkout.layout") || Time.now > deadline
    assert c.all(context: { key: "u" }).key?("checkout.layout")
  end

  def test_remote_mode
    api = FakeApi.new([])
    api.results = {
      "checkout.one-page" => { "flagKey" => "checkout.one-page", "value" => true, "variation" => "on",
                               "reason" => { "kind" => "RULE_MATCH", "ruleId" => "pro", "inRollout" => false } }
    }
    c = Rolloutlab::Client.new(sdk_key: "rl_cli_test", http: api, context: { key: "u1" }, poll_interval: 0, flush_interval: 0)
    @clients << c
    c.ready(timeout: 5)
    assert_equal :remote, c.mode
    assert c.enabled?("checkout.one-page")
    assert_equal "pro", c.detail("checkout.one-page", false).reason.rule_id
    assert_equal({ "context" => { "key" => "u1" } }, JSON.parse(api.requests.first.body))
    c.identify({ key: "u2" })
    assert_equal({ "context" => { "key" => "u2" } }, JSON.parse(api.requests.last.body))
    assert_equal({ "checkout.one-page" => true }, c.all)
  end

  def test_reads_never_raise_on_bad_data
    api = ->(_r) { [200, {}, JSON.generate({ "flags" => [{ "key" => "bad", "config" => "nope" }, 42] })] }
    c = client(api)
    d = c.detail("bad", "fb", context: { key: "u" })
    assert_equal ["fb", "MALFORMED_FLAG"], [d.value, d.reason.error_kind]
  end

  def test_ready_timeout
    slow = ->(_r) { sleep 1; [200, {}, '{"flags":[]}'] }
    c = Rolloutlab::Client.new(sdk_key: "rl_srv_test", http: slow, poll_interval: 0, flush_interval: 0)
    @clients << c
    refute c.ready(timeout: 0.05)
    assert c.ready(timeout: 5)
  end

  def test_after_fork_restarts_and_drops_parent_events
    api = FakeApi.new([FLAG])
    c = client(api, poll_interval: 0.05)
    c.track("m", context: { key: "u" })
    reader, writer = IO.pipe
    pid = fork do
      reader.close
      c.enabled?("checkout.one-page", context: { key: "u" }) # triggers after_fork
      threads = Thread.list.map(&:name).compact.grep(/rolloutlab/)
      queued = c.instance_variable_get(:@queue).count { |e| e["type"] == "track" }
      writer.write(JSON.generate([threads.sort, queued]))
      writer.close
      exit!(0)
    end
    writer.close
    Process.wait(pid)
    threads, queued = JSON.parse(reader.read)
    assert_equal ["rolloutlab-poller"], threads
    assert_equal 0, queued
  end

  def test_symbol_and_string_keys_are_the_same
    c = client(FakeApi.new([FLAG]))
    a = c.detail("checkout.one-page", false, context: { key: "u", plan: "pro" })
    b = c.detail("checkout.one-page", false, context: { "key" => "u", "plan" => "pro" })
    assert_equal a.to_h, b.to_h
  end

  def test_global_configure
    api = FakeApi.new([FLAG])
    Rolloutlab.configure do |cfg|
      cfg.sdk_key = "rl_srv_test"
      cfg.http = api
      cfg.poll_interval = 0
      cfg.flush_interval = 0
    end
    Rolloutlab.client.ready(timeout: 5)
    assert Rolloutlab.enabled?("checkout.one-page", context: { key: "user-vip" })
    Rolloutlab.track("signup", context: { key: "user-vip" })
    Rolloutlab.shutdown
    assert(api.events.any? { |e| e["type"] == "track" })
  end
end
