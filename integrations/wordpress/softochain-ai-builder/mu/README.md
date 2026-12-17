# Preinstalling as a must-use plugin (hosting)

1. Copy the plugin folder to `wp-content/mu-plugins/softochain-ai-builder/`.
2. Copy `mu/softochain-ai-builder-mu-loader.php` to `wp-content/mu-plugins/`.
3. Done: the "AI Site Builder" menu appears for administrators. There is no activation hook in mu mode, so the first-run notice on the Dashboard points users to the wizard.

Hosts can set defaults with filters (e.g. `softochain_aib_daily_limit`, `softochain_aib_hosted_live`, `softochain_aib_license_tier`).
