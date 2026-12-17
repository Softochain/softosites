<?php

declare(strict_types=1);

/**
 * FOSSBilling Sites Module - Admin controller (navigation and Twig pages)
 *
 * @copyright SoftoChain (https://softochain.com)
 * @license   Apache-2.0
 */

namespace Box\Mod\Sites\Controller;

use FOSSBilling\InjectionAwareInterface;
use Pimple\Container;

class Admin implements InjectionAwareInterface
{
    protected ?Container $di = null;

    public function setDi(Container $di): void
    {
        $this->di = $di;
    }

    public function getDi(): ?Container
    {
        return $this->di;
    }

    public function fetchNavigation(): array
    {
        return [
            'subpages' => [
                [
                    'location' => 'order',
                    'index' => 270,
                    'label' => __trans('Websites (Sites)'),
                    'uri' => $this->di['url']->adminLink('sites'),
                    'class' => '',
                ],
                [
                    'location' => 'system',
                    'index' => 108,
                    'label' => __trans('Sites Settings'),
                    'uri' => $this->di['url']->adminLink('sites/settings'),
                    'class' => '',
                ],
            ],
        ];
    }

    public function register(\Box_App &$app): void
    {
        $app->get('/sites', 'get_projects', [], static::class);
        $app->get('/sites/settings', 'get_settings', [], static::class);
    }

    public function get_projects(\Box_App $app): string
    {
        $this->di['is_admin_logged'];

        return $app->render('mod_sites_projects');
    }

    public function get_settings(\Box_App $app): string
    {
        $this->di['is_admin_logged'];

        return $app->render('mod_sites_settings');
    }
}
