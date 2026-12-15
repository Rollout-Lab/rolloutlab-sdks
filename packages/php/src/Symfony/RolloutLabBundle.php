<?php

declare(strict_types=1);

namespace RolloutLab\Symfony;

use RolloutLab\Client;
use RolloutLab\Store\FileStore;
use Symfony\Component\Config\Definition\Configurator\DefinitionConfigurator;
use Symfony\Component\DependencyInjection\ContainerBuilder;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\DependencyInjection\Reference;
use Symfony\Component\HttpKernel\Bundle\AbstractBundle;

/**
 * Symfony bundle: registers {@see Client} as a service (autowirable) and sends events on kernel.terminate.
 *
 * ```yaml
 * # config/packages/rolloutlab.yaml
 * rolloutlab:
 *     sdk_key: '%env(ROLLOUTLAB_SERVER_KEY)%'
 * ```
 */
final class RolloutLabBundle extends AbstractBundle
{
    protected string $extensionAlias = 'rolloutlab';

    public function configure(DefinitionConfigurator $definition): void
    {
        $definition->rootNode()
            ->children()
                ->scalarNode('sdk_key')->isRequired()->info('Server key (rl_srv_…) for this environment.')->end()
                ->scalarNode('base_url')->defaultValue('https://api.rolloutlab.dev')->end()
                ->integerNode('poll_interval')->defaultValue(30)->min(0)->info('Seconds the cached ruleset stays fresh.')->end()
                ->scalarNode('cache')->defaultNull()->info('Service id of a PSR-16 cache (or RolloutLab\\Store\\Store). Defaults to a file in the kernel cache folder.')->end()
                ->floatNode('timeout')->defaultValue(3.0)->end()
                ->booleanNode('expose_all')->defaultFalse()->end()
            ->end();
    }

    /** @param array<string, mixed> $config */
    public function loadExtension(array $config, ContainerConfigurator $container, ContainerBuilder $builder): void
    {
        $services = $container->services();
        $services->set('rolloutlab.store', FileStore::class)->args(['%kernel.cache_dir%/rolloutlab']);
        $services->set(Client::class)
            ->public()
            ->args([
                '$sdkKey' => $config['sdk_key'],
                '$baseUrl' => $config['base_url'],
                '$pollInterval' => $config['poll_interval'],
                '$cache' => new Reference($config['cache'] ?? 'rolloutlab.store'),
                '$exposeAll' => $config['expose_all'],
                '$timeout' => $config['timeout'],
                '$onError' => [new Reference(ErrorLogger::class), 'log'],
            ]);
        $services->alias('rolloutlab', Client::class)->public();
        $services->set(ErrorLogger::class)
            ->args([new Reference('logger', ContainerBuilder::NULL_ON_INVALID_REFERENCE)]);
        $services->set(TerminateListener::class)
            ->args([new Reference(Client::class), new Reference(ErrorLogger::class)])
            ->tag('kernel.event_listener', ['event' => 'kernel.terminate'])
            ->tag('kernel.event_listener', ['event' => 'console.terminate']);
    }
}
