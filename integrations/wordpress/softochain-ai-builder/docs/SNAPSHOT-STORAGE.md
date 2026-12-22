# Undo history and snapshot storage

Before an agent changes something, SoftoChain AI Builder saves enough to undo it. The Pro add-on can save much
more. Before `run-php` or `wp-cli` it copies **every table with the site's prefix**, along with every file it writes.
These copies are a full database dump and must never be reachable over HTTP.

## Where the files live

The store is `<base>/softochain-ai-builder/history/<token>/`. `<token>` is a random value kept in the
`softochain_aib_history_token` option. The base folder is chosen in this order:

1. The `SOFTOCHAIN_AIB_PRIVATE_DIR` constant (in `wp-config.php`), if the folder exists or can be created and is
   writable.
2. The `softochain_aib_private_dir` filter. It receives the constant's value or `''`. Return a folder to override it.
3. The folder chosen earlier, kept in the `softochain_aib_history_storage` option, so entries do not move around.
4. An automatic private folder **outside the web root**, if PHP can write there:
   - `<site folder>/private/softochain-private`. Only tried when a `private` folder already exists next to the
     WordPress folder, as on Hestia and Vesta.
   - `<parent of the WordPress folder>/softochain-private`.
   - Hosts can change this list with the `softochain_aib_private_dir_candidates` filter.
5. Fallback: `wp-content/uploads/softochain-ai-builder-<random>/history/`. The random suffix is kept in the
   `softochain_aib_history_suffix` option, so the URL cannot be guessed. Every level holds:
   - `index.php` (empty).
   - `.htaccess` with `Require all denied` (Apache 2.4) and `Order allow,deny` / `Deny from all` (Apache 2.2).
   - `web.config` that denies every request (IIS).

A folder counts as "in the web root" if it is under `ABSPATH`, `WP_CONTENT_DIR`, the uploads folder or
`DOCUMENT_ROOT`, after links are resolved. If the store ends up there, administrators see a warning on the
SoftoChain screens with the exact nginx rule to add.

Example `wp-config.php` line (above "That's all, stop editing!"):

```php
define( 'SOFTOCHAIN_AIB_PRIVATE_DIR', '/home/USER/softochain-private' );
```

### nginx

nginx ignores `.htaccess` and `web.config`. If the store is under uploads, add a rule to the `server` block
**before** the `location ~ \.php$` block. With the store's exact folder (shown in the admin notice):

```nginx
location ^~ /wp-content/uploads/softochain-ai-builder-RANDOMSUFFIX/ { deny all; return 404; }
```

Or block every SoftoChain storage folder, old and new:

```nginx
location ~* ^/wp-content/uploads/softochain-ai-builder[^/]*/ { deny all; return 404; }
```

Reload nginx afterwards (`nginx -t && systemctl reload nginx`). Then check that
`https://example.com/wp-content/uploads/softochain-ai-builder-RANDOMSUFFIX/history/index.php` returns 403 or 404.
The better fix is to set `SOFTOCHAIN_AIB_PRIVATE_DIR` to a folder outside the web root.

## Moving from older versions

Older versions stored everything in `wp-content/uploads/softochain-ai-builder/history/<token>/`. On the first
request after the update:

- The token folder is moved to the new base folder: a rename when the target does not exist yet, otherwise a copy
  that never overwrites, with the two indexes merged. The old folder is removed afterwards.
- If the move fails, for example because of a permission problem or another file system, the old place stays in
  use and gets the deny files. The move is retried a day later.
- Old entries keep working. They can still be listed, undone and restored.
- If the `history` folder or one of its parents changes later (constant, filter, or the private folder becoming
  available), the entries move again the same way.

## Integrity (HMAC)

Every `index.json`, every `manifest.json` and the Pro `guard.json` are sealed:

```json
{"v":2,"sig":"<hmac-sha256>","body":"<json>"}
```

- The key is `HMAC-SHA256("softochain-aib-history-v2", wp_salt('auth'))`. The HMAC covers the file's name
  (`index`, `manifest:<entry id>`, `guard`) and the body, so a file cannot be swapped for another.
- A manifest with a bad or missing seal is never used. Undo fails with `softochain_aib_integrity`.
- A bad index is renamed to `index.json.untrusted-<time>` and a new, empty index is started.
- An unsigned or bad `guard.json` is ignored, and the guard starts from an empty state.
- Files written by older versions are sealed once, the first time the new version runs (trust on first use).
- **Rotating the WordPress salts invalidates every seal.** Older entries can no longer be undone after that.
  The guard reinstalls itself with the new key on the next admin page load.
- The must-use guard (`wp-content/mu-plugins/0-softochain-aib-guard.php`) has the sealing key written into it,
  because it runs before WordPress can work out the salts. Protect it like `wp-config.php`. PHP files are run,
  not served, so the web server never shows the key.
- Stored option values are not passed to `maybe_unserialize()`. Serialized values are read with
  `unserialize( ..., array( 'allowed_classes' => array( 'stdClass' ) ) )`, so no plugin class can be created
  from a history file.

## Size and retention

The history is pruned after each saved entry, oldest first, by three limits. Snapshot blobs count towards the size.

| Limit | Default | Constant | Range |
| --- | --- | --- | --- |
| Total size (MB, blobs included) | 500 | `SOFTOCHAIN_AIB_HISTORY_MAX_MB` | 10-20000 |
| Entries | 200 | `SOFTOCHAIN_AIB_HISTORY_MAX_ENTRIES` | 5-5000 |
| Age (days, 0 = no limit) | 90 | `SOFTOCHAIN_AIB_HISTORY_MAX_DAYS` | 0-3650 |

- The saved option `softochain_aib_history_settings` holds the values; the constants override it.
- Everything can be changed with the `softochain_aib_history_limits` filter.
- The newest entry that can be undone is always kept.
- Blob or entry folders that no entry refers to, left by a crash, are removed after 6 hours.
- The `softochain_aib_history_entry_removed` action fires when an entry's files are deleted.

The Pro `db_cap_mb` setting still limits how much one database snapshot can hold.

## File restore checks

Every file path read back from a manifest or from `guard.json` is checked again before anything is written or
deleted. The path must:

- be absolute, with no `.` or `..` segments and no NUL byte;
- be inside `ABSPATH` or `WP_CONTENT_DIR` after links are resolved;
- not be a link and not be `wp-config.php`;
- not be inside the history store (current or old), a `.git` folder, or the guard file itself.

Blob names must match `blobs/<id>/<name>.bin` and are checked against the SHA-256 stored when they were saved.
The must-use guard runs the same checks without WordPress before it copies or deletes files after a fatal error.

## Database restore

Restoring a snapshotted table (Pro):

1. Checks the table name, the blob, and the columns. Only columns that still exist are restored, and a schema
   change is reported as a warning.
2. **Backs up the table as it is now** into a new history entry with status `backup`. The undo or restore result
   gives its id under `backup`. Undoing that entry with `history-undo` reverses the restore, as long as no newer
   change has been recorded.
3. Compares rows by primary key. Unchanged rows are left alone, changed rows are deleted and inserted again, and
   rows missing from the snapshot are put back.
4. **Rows added after the snapshot** (primary key above the snapshot's highest, or not in the snapshot) are listed
   in the warnings and removed by default. They are in the backup entry. Return `false` from the
   `softochain_aib_restore_remove_newer_rows` filter (arguments: `$remove`, `$table`, `$count`) to keep them.
5. Tables without a primary key are fully replaced, with a warning that gives the row counts. `options` and
   `usermeta` are never restored without a primary key.
6. Everything runs inside `START TRANSACTION` ... `COMMIT`. Any failed statement causes a `ROLLBACK` and an error,
   and the backup entry is kept.
7. Plugin options (`softochain_aib*`), application passwords and session tokens are never overwritten, so a
   restore cannot lock out the current admin.

**MyISAM caveat:** MyISAM tables ignore transactions. A failure part-way through a restore cannot be rolled
back there. The restore warns when a table uses MyISAM. Use the backup entry to recover in that case. SQLite (the
SQLite Database Integration drop-in) and InnoDB roll back normally.

## Options and files created

- Options:
  - `softochain_aib_history_token`
  - `softochain_aib_history_storage`
  - `softochain_aib_history_suffix`
  - `softochain_aib_history_format`
  - `softochain_aib_history_settings`
- Folders: the store described above, plus the old `uploads/softochain-ai-builder/` while it still holds anything.
