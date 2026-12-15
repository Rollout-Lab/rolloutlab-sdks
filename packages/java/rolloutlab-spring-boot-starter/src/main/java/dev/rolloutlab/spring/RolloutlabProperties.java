package dev.rolloutlab.spring;

import dev.rolloutlab.Mode;
import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Settings under {@code rolloutlab.*} in {@code application.yml}.
 *
 * <pre>
 * rolloutlab:
 *   sdk-key: ${ROLLOUTLAB_SERVER_KEY}
 * </pre>
 */
@ConfigurationProperties(prefix = "rolloutlab")
public class RolloutlabProperties {
  /** Turns the auto-configured client off. */
  private boolean enabled = true;

  /** Server key (rl_srv_…) for local evaluation. Required. Read it from an environment variable, not the file. */
  private String sdkKey;

  /** API base URL. */
  private String baseUrl = "https://api.rolloutlab.dev";

  /** LOCAL or REMOTE. Defaults to LOCAL for rl_srv_ keys and REMOTE otherwise. */
  private Mode mode;

  /** How often to re-fetch flags. 0 turns polling off. */
  private Duration pollInterval = Duration.ofSeconds(30);

  /** How often to send exposure and track events. 0 turns the timer off. */
  private Duration flushInterval = Duration.ofSeconds(5);

  /** Connect and request timeout for calls to the API. */
  private Duration requestTimeout = Duration.ofSeconds(10);

  /** How long application startup waits for the first fetch. 0 doesn't wait; reads serve fallbacks until it lands. */
  private Duration startupWait = Duration.ofSeconds(2);

  /** Send an exposure for every evaluation, not only rollouts and experiments. */
  private boolean exposeAll = false;

  public boolean isEnabled() {
    return enabled;
  }

  public void setEnabled(boolean enabled) {
    this.enabled = enabled;
  }

  public String getSdkKey() {
    return sdkKey;
  }

  public void setSdkKey(String sdkKey) {
    this.sdkKey = sdkKey;
  }

  public String getBaseUrl() {
    return baseUrl;
  }

  public void setBaseUrl(String baseUrl) {
    this.baseUrl = baseUrl;
  }

  public Mode getMode() {
    return mode;
  }

  public void setMode(Mode mode) {
    this.mode = mode;
  }

  public Duration getPollInterval() {
    return pollInterval;
  }

  public void setPollInterval(Duration pollInterval) {
    this.pollInterval = pollInterval;
  }

  public Duration getFlushInterval() {
    return flushInterval;
  }

  public void setFlushInterval(Duration flushInterval) {
    this.flushInterval = flushInterval;
  }

  public Duration getRequestTimeout() {
    return requestTimeout;
  }

  public void setRequestTimeout(Duration requestTimeout) {
    this.requestTimeout = requestTimeout;
  }

  public Duration getStartupWait() {
    return startupWait;
  }

  public void setStartupWait(Duration startupWait) {
    this.startupWait = startupWait;
  }

  public boolean isExposeAll() {
    return exposeAll;
  }

  public void setExposeAll(boolean exposeAll) {
    this.exposeAll = exposeAll;
  }
}
