package dev.rolloutlab;

/** How the client evaluates flags. */
public enum Mode {
  /** Download the ruleset and evaluate in-process. Needs a server key ({@code rl_srv_…}). The default for servers. */
  LOCAL,
  /**
   * Ask the API to evaluate for the client's context, so rules never leave the server. Use with a client key ({@code
   * rl_cli_…}) in code that users can inspect, such as a desktop app.
   */
  REMOTE
}
