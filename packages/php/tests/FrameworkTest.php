<?php

declare(strict_types=1);

namespace RolloutLab\Tests;

use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Support\Facades\Facade;
use PHPUnit\Framework\TestCase;
use RolloutLab\Client;
use RolloutLab\Laravel\Facades\RolloutLab;
use RolloutLab\Laravel\RolloutLabServiceProvider;
use RolloutLab\Store\FileStore;
use RolloutLab\Symfony\RolloutLabBundle;
use RolloutLab\Symfony\TerminateListener;
use Symfony\Component\DependencyInjection\Compiler\CompilerPassInterface;
use Symfony\Component\DependencyInjection\Compiler\PassConfig;
use Symfony\Component\DependencyInjection\ContainerBuilder;

final class FrameworkTest extends TestCase
{
    public function testLaravelServiceProviderAndFacade(): void
    {
        if (!class_exists(Container::class)) {
            // CI's PHP 8.1 job runs without Laravel: Laravel 11+ needs PHP 8.2, and Laravel 10 needs Carbon 2,
            // which Composer blocks for security advisories.
            self::markTestSkipped('Laravel is not installed');
        }
        $app = new Container();
        $app->instance('config', new Repository(['rolloutlab' => [
            'sdk_key' => 'rl_srv_laravel',
            'base_url' => 'https://flags.example.test/',
            'poll_interval' => 60,
            'cache_store' => false,
        ]]));
        $provider = new RolloutLabServiceProvider($app);
        $provider->register();
        $provider->boot();

        $client = $app->make(Client::class);
        self::assertSame($client, $app->make('rolloutlab'), 'one shared client');
        self::assertSame('rl_srv_laravel', $client->sdkKey);
        self::assertSame('https://flags.example.test', $client->baseUrl);
        self::assertSame(60.0, $client->pollInterval);
        // defaults merged from the package config
        self::assertSame(3.0, $app['config']->get('rolloutlab.timeout'));

        Facade::setFacadeApplication($app);
        self::assertSame($client, RolloutLab::getFacadeRoot());
        Facade::setFacadeApplication(null);
    }

    public function testSymfonyBundleRegistersTheClient(): void
    {
        $builder = new ContainerBuilder();
        $builder->setParameter('kernel.cache_dir', sys_get_temp_dir());
        $builder->setParameter('kernel.environment', 'test');
        $builder->setParameter('kernel.build_dir', sys_get_temp_dir());
        $builder->setParameter('kernel.debug', false);
        $bundle = new RolloutLabBundle();
        $ext = $bundle->getContainerExtension();
        $builder->registerExtension($ext);
        $builder->loadFromExtension('rolloutlab', ['sdk_key' => 'rl_srv_symfony', 'poll_interval' => 15]);
        $tags = [];
        $builder->addCompilerPass(new class ($tags) implements CompilerPassInterface {
            public function __construct(private array &$tags)
            {
            }

            public function process(ContainerBuilder $container): void
            {
                $def = $container->getDefinition(TerminateListener::class);
                $def->setPublic(true);
                $container->getDefinition('rolloutlab.store')->setPublic(true);
                $this->tags = array_column($def->getTag('kernel.event_listener'), 'event');
            }
        }, PassConfig::TYPE_BEFORE_REMOVING);
        $builder->compile();

        $client = $builder->get(Client::class);
        self::assertInstanceOf(Client::class, $client);
        self::assertSame('rl_srv_symfony', $client->sdkKey);
        self::assertSame(15.0, $client->pollInterval);
        self::assertSame('https://api.rolloutlab.dev', $client->baseUrl);
        self::assertInstanceOf(FileStore::class, $builder->get('rolloutlab.store'));
        self::assertSame($client, $builder->get('rolloutlab'));
        self::assertInstanceOf(TerminateListener::class, $builder->get(TerminateListener::class));
        self::assertSame(['kernel.terminate', 'console.terminate'], $tags);
    }
}
