package dev.rolloutlab;

/** A failed request to the Rollout Lab API. Passed to the client's error handler; flag reads never throw it. */
public class RolloutlabException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  public RolloutlabException(String message) {
    super("rolloutlab: " + message);
  }

  public RolloutlabException(String message, Throwable cause) {
    super("rolloutlab: " + message, cause);
  }
}
