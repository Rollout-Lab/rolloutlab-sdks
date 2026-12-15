package dev.rolloutlab.spring;

import dev.rolloutlab.RolloutlabClient;
import dev.rolloutlab.Transport;
import org.apache.commons.logging.Log;
import org.apache.commons.logging.LogFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;

/**
 * Creates one {@link RolloutlabClient} bean when {@code rolloutlab.sdk-key} is set. The client is closed (and its
 * queued events sent) when the application context shuts down. Define your own {@code RolloutlabClient} bean to
 * replace it, or a {@link Transport} bean to change how it makes HTTP calls.
 */
@AutoConfiguration
@ConditionalOnClass(RolloutlabClient.class)
@ConditionalOnProperty(prefix = "rolloutlab", name = "enabled", havingValue = "true", matchIfMissing = true)
@EnableConfigurationProperties(RolloutlabProperties.class)
public class RolloutlabAutoConfiguration {
  private static final Log log = LogFactory.getLog(RolloutlabClient.class);

  @Bean(destroyMethod = "close")
  @ConditionalOnMissingBean
  @ConditionalOnProperty(prefix = "rolloutlab", name = "sdk-key")
  public RolloutlabClient rolloutlabClient(RolloutlabProperties props, ObjectProvider<Transport> transport) {
    RolloutlabClient.Builder b =
        RolloutlabClient.builder(props.getSdkKey())
            .baseUrl(props.getBaseUrl())
            .pollInterval(props.getPollInterval())
            .flushInterval(props.getFlushInterval())
            .requestTimeout(props.getRequestTimeout())
            .exposeAll(props.isExposeAll())
            .onError(e -> log.warn(e.getMessage()));
    if (props.getMode() != null) b.mode(props.getMode());
    Transport t = transport.getIfAvailable();
    if (t != null) b.transport(t);
    RolloutlabClient client = b.build();
    if (!props.getStartupWait().isZero() && !client.awaitReady(props.getStartupWait())) {
      log.warn("rolloutlab: flags not loaded after " + props.getStartupWait() + "; serving fallbacks until they are");
    }
    return client;
  }
}
