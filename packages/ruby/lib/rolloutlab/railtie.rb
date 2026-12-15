# frozen_string_literal: true

module Rolloutlab
  # Loaded automatically in Rails apps. Configure the client in config/initializers/rolloutlab.rb with
  # Rolloutlab.configure; the client starts on first use, restarts its poller in forked workers, and
  # flushes events when the process exits.
  class Railtie < ::Rails::Railtie
    config.after_initialize do
      if defined?(::ActiveSupport::ForkTracker) && ::ActiveSupport::ForkTracker.respond_to?(:after_fork)
        ::ActiveSupport::ForkTracker.after_fork { Rolloutlab.after_fork }
      end
    end
  end
end
