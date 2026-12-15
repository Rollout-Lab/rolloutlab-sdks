# frozen_string_literal: true

require "net/http"
require "uri"

module Rolloutlab
  # One HTTP request the client wants to make. `headers` keys are lowercase.
  Request = Struct.new(:method, :url, :headers, :body, keyword_init: true)

  # The answer to a Request. `headers` keys are lowercase.
  Response = Struct.new(:status, :headers, :body, keyword_init: true) do
    def ok? = status.between?(200, 299)
  end

  # The default HTTP client, built on `net/http` from the standard library.
  #
  # Pass your own as `http:` to Rolloutlab::Client: anything that responds to `call(request)` and
  # returns a Response (or `[status, headers, body]`). Tests and offline demos use a lambda.
  class NetHttpTransport
    def initialize(open_timeout: 5, read_timeout: 10)
      @open_timeout = open_timeout
      @read_timeout = read_timeout
    end

    def call(request)
      uri = URI(request.url)
      klass = request.method == "POST" ? Net::HTTP::Post : Net::HTTP::Get
      req = klass.new(uri)
      request.headers.each { |k, v| req[k] = v }
      req.body = request.body if request.body
      Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https",
                                          open_timeout: @open_timeout, read_timeout: @read_timeout) do |http|
        res = http.request(req)
        headers = {}
        res.each_header { |k, v| headers[k.downcase] = v }
        Response.new(status: res.code.to_i, headers: headers, body: res.body.to_s)
      end
    end
  end
end
