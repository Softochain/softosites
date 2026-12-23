# SoftoChain AI Builder on every new WordPress install (HestiaCP + SC Panel)

Both Hestia's own WordPress installer and SC Panel's one-click install (`v-jade-qi-install`) run Hestia's
`WordPressSetup.php`. A marked block at the end of its `setupApplication()` calls `v-softo-wp-addon USER DOCROOT`, which:

1. copies `/usr/local/softochain/wp/softochain-ai-builder.zip` into `wp-content/plugins/` as the hosting user
   (skipped when a `softochain-ai-builder` folder is already there);
2. activates it with wp-cli when WordPress is installed, or else drops a one-shot mu-plugin
   (`softochain-ai-builder-activate.php`) that activates it on the first page load and deletes itself;
3. never fails the WordPress install, and refuses a docroot that is not the user's own `~/web/*/public_html`.

Existing sites are never touched: it only runs inside a new install.

## Install / update / check / remove (as root on the server)

```bash
cd integrations/wordpress/softochain-ai-builder && bash bin/package.sh && cp softochain-ai-builder.zip ../../../deploy/hestia-wp-hook/
scp -r deploy/hestia-wp-hook root@SERVER:/root/softochain-wp-hook
ssh root@SERVER '/root/softochain-wp-hook/apply-hestia-hook.sh'          # idempotent; backs up WordPressSetup.php first
ssh root@SERVER '/root/softochain-wp-hook/apply-hestia-hook.sh --check'  # after every Hestia upgrade: re-run apply if MISSING
ssh root@SERVER 'touch /usr/local/softochain/wp/disabled'               # kill switch: new sites stop getting the plugin
ssh root@SERVER '/root/softochain-wp-hook/apply-hestia-hook.sh --revert' # removes the block (backup kept)
```

Backups: `/root/backups/softochain-wp-hook/` (made by the script) and `/root/backups/softosites-wp-hook-20261223/`
(the original `WordPressSetup.php`, md5 85c1bc11…, and `v-jade-qi-install`). Full rollback:
`cp /root/backups/softosites-wp-hook-20261223/WordPressSetup.php /usr/local/hestia/web/src/app/WebApp/Installers/WordPress/ && rm /usr/local/hestia/bin/v-softo-wp-addon`.

Public download of the same zip: https://aisitebuilder.softochain.com/downloads/softochain-ai-builder.zip
(nginx `location =` block in `softosites-00-base.conf`, from `deploy/nginx/templates/base.conf.template`).
