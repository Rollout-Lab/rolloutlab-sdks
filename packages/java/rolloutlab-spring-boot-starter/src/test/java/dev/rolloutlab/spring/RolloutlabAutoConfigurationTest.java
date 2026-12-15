package dev.rolloutlab.spring;

import static org.assertj.core.api.Assertions.assertThat;

import dev.rolloutlab.EvalContext;
import dev.rolloutlab.Mode;
import dev.rolloutlab.RolloutlabClient;
import dev.rolloutlab.Transport;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class RolloutlabAutoConfigurationTest {
  static final String FLAGS =
      "{\"flags\":[{\"key\":\"beta\",\"kind\":\"boolean\",\"variations\":[{\"key\":\"off\",\"value\":false},{\"key\":\"on\",\"value\":true}],"
          + "\"config\":{\"enabled\":true,\"offVariation\":\"off\",\"fallthrough\":{\"variation\":\"on\"},\"version\":1}}]}";

  final ApplicationContextRunner runner =
      new ApplicationContextRunner()
          .withConfiguration(AutoConfigurations.of(RolloutlabAutoConfiguration.class))
          .withBean(
              Transport.class,
              () ->
                  req ->
                      req.getUrl().endsWith("/sdk/v1/flags")
                          ? new Transport.Response(200, Map.of(), FLAGS)
                          : new Transport.Response(202, Map.of(), ""));

  @Test
  void createsAClientFromProperties() {
    runner
        .withPropertyValues("rolloutlab.sdk-key=rl_srv_test", "rolloutlab.poll-interval=0s", "rolloutlab.base-url=https://api.test")
        .run(
            ctx -> {
              RolloutlabClient flags = ctx.getBean(RolloutlabClient.class);
              assertThat(flags.getMode()).isEqualTo(Mode.LOCAL);
              assertThat(flags.isEnabled("beta", EvalContext.of("user-1"))).isTrue();
            });
  }

  @Test
  void noKeyNoClient() {
    runner.run(ctx -> assertThat(ctx).doesNotHaveBean(RolloutlabClient.class));
  }

  @Test
  void canBeTurnedOff() {
    runner
        .withPropertyValues("rolloutlab.sdk-key=rl_srv_test", "rolloutlab.enabled=false")
        .run(ctx -> assertThat(ctx).doesNotHaveBean(RolloutlabClient.class));
  }

  @Test
  void backsOffForYourOwnBean() {
    RolloutlabClient mine =
        RolloutlabClient.builder("rl_srv_mine")
            .transport(req -> new Transport.Response(500, Map.of(), ""))
            .pollInterval(java.time.Duration.ZERO)
            .build();
    runner
        .withPropertyValues("rolloutlab.sdk-key=rl_srv_test")
        .withBean("mine", RolloutlabClient.class, () -> mine)
        .run(ctx -> assertThat(ctx.getBean(RolloutlabClient.class)).isSameAs(mine));
    mine.close();
  }
}
