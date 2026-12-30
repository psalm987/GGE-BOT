# Settings (infra/.env)

`infra/.env` holds every setting and secret. It is git-ignored; never commit it. Compose refuses to start while a required value is empty.

| Variable | Read by | Required | Meaning |
|---|---|---|---|
| `DOMAIN` | web, api, grafana | yes | Base domain. The website lives on it, and the rest at `app.`, `admin.`, `docs.` and `grafana.` under it. The website's links are built from it, so a new domain needs a new build. |
| `ACME_EMAIL` | web | yes | Email for Let's Encrypt certificate notices. |
| `GGE_VERSION` | all | no | Image tag and the version the runner reports. Default `latest`. |
| `POSTGRES_PASSWORD` | postgres, api, runner, migrate, grafana, backup | yes | Database password. `openssl rand -hex 32`. |
| `SEAL_PUBLIC_KEY` | api | yes | Seals game passwords on write. From `tools/dev/keygen.ts`. |
| `SEAL_PRIVATE_KEY` | runner | yes | Opens game passwords to log bots in. Only the runner gets it. Back it up apart from the database. |
| `TOTP_ENCRYPTION_KEY` | api | yes | Encrypts each admin's authenticator secret in the database. Base64 of exactly 32 bytes: `openssl rand -base64 32`, or the third line `tools/dev/keygen.ts` prints. If you lose or change it, no admin's authenticator code works and every admin must be reset with `reset-2fa` ([security.md](security.md#admin-two-factor-sign-in)). |
| `CENTRIFUGO_TOKEN_SECRET` | api, centrifugo | yes | Signs the short-lived tokens that let a browser open the live-update socket. `openssl rand -hex 32`, at least 32 characters. If you change it, open sockets stay up until their tokens expire (15 minutes), then reconnect with new ones. |
| `GRAFANA_ADMIN_PASSWORD` | grafana | yes | Grafana's `admin` login. |
| `GRAFANA_ADMIN_USER` | grafana | no | Default `admin`. |
| `GRAFANA_ALERT_DISCORD_WEBHOOK` | grafana | no | Discord webhook URL that receives every Grafana alert ([observability.md](observability.md#alerts)). Empty: alerts show in Grafana only. |
| `MAX_ACCOUNTS` | runner | no | Most bots the runner will run at once. Default 50. Accounts past it show "The runner is at capacity". |
| `START_GAP_MS` | runner | no | Milliseconds between two bot logins. Default 2000. |
| `GAME_CLIENT_VERSION` | runner | no | The client version the bot announces. Set it when the game updates and logins start failing; default 166. |
| `GAME_CLIENT_BUILD` | runner | no | Pins the HTML5 client build number the bot sends at login and in `vck`. Leave it empty: the runner reads the live build from the game's CDN at start, every 10 minutes, and soon after a failed read or a refused login. It keeps the last build it read in the `gamedata` volume, for a start without a network. It has to follow the game's releases because the server drops the connection after `vck` when the build is out of date (the bot reports `CLIENT_VERSION_REJECTED`). The number is the client version with minor and patch padded to three digits: 1.173.9 is 1173009. |
| `WORKER_MAX_OLD_MB` | runner | no | Heap cap per bot, in MB. Default 512. A bot that goes over is stopped and retried, and its run says "The bot ran out of memory". |
| `INBOUND_STALE_MS` | runner | no | Milliseconds of silence from the game after which a logged-in bot reconnects. Off when unset. Set it to about 3× the p99 of `bot_inbound_gap_seconds` ([observability.md](observability.md#liveness)). |
| `AUDIT_RETENTION_DAYS` | runner | no | Days to keep audit log entries. Default 365. The runner deletes older entries hourly ([operations.md](operations.md#disk)). |
| `PROXY_REQUIRED` | runner | no | `true` stops an account that has no proxy from connecting directly. The account doesn't start and shows "No proxy is free". Default `false` ([operations.md](operations.md#proxies)). |
| `BOT_HUMANIZE` | runner | no | Comma list of humanization flags to turn on: `pin_jitter`, `measured_timing`, `lognormal_delays`, `map_grid`, `nch`, `login_sequence`, `attack_dialog`. Empty: all off. The runner refuses to start on an unknown name ([observability.md](observability.md#humanization-flags)). |
| `BOT_HUMANIZE_ACCOUNTS` | runner | no | Comma list of account ids that get the `BOT_HUMANIZE` flags. Empty: every account. |
| `DISCORD_TOKEN` | runner | no | Discord bot token. Enables the Discord plugins. The runner opens one Discord connection with it for all bots; the bots never receive the token ([architecture.md](../architecture.md#discord)). |
| `RESEND_API_KEY` | api | no | Resend API key. Without it the API logs each email (link included) instead of sending it, so verification and reset links only reach the log. |
| `EMAIL_FROM` | api | with the key | Sender, e.g. `NeiseBot <noreply@example.com>`. Its domain must be verified in Resend. |
| `SUPPORT_EMAIL` | api | no | Inbox the docs site's Contact form mails to. The mail goes out through Resend, so it needs a working `RESEND_API_KEY`. Empty: `POST /contact` answers 503 and the form says contact is unavailable. |
| `TURNSTILE_SECRET_KEY` | api | no | Cloudflare Turnstile secret. Set it together with `VITE_TURNSTILE_SITE_KEY` to require a captcha on signup and on the docs Contact form. Empty turns the captcha off. |
| `VITE_TURNSTILE_SITE_KEY` | web (build) | no | Turnstile site key, baked into the player app and the docs site at build time (compose also passes it to the docs build as `PUBLIC_TURNSTILE_SITE_KEY`). Empty hides the widget, so leave both unset or set both. |
| `PAYSTACK_SECRET_KEY` | api | no | Paystack secret key (`sk_test_…` or `sk_live_…`). Without it an admin can't turn billing on, so every player keeps their bot limit (`users.max_bots`) and no licences are needed, and nobody can pay online. Setup and the go-live steps are in [dokploy.md](dokploy.md#paystack). |
| `PAYSTACK_BASE_URL` | api | no | Testing only. Where the API sends Paystack calls; default `https://api.paystack.co`. The test suite points it at a stub. The compose files don't pass it, so setting it in `infra/.env` changes nothing. |
| `MAXMIND_ACCOUNT_ID` | geoip | no | MaxMind account ID. With the license key, lets the `geoip` service download GeoLite2-Country ([dokploy.md](dokploy.md#ip-language-detection)). |
| `MAXMIND_LICENSE_KEY` | geoip | no | MaxMind license key. Without both values, "Automatic" language uses the browser's `Accept-Language` instead of the visitor's country. |
| `GEOIP_URL` | api | no | Where the API asks for a country. Leave it unset to use the bundled service at `http://geoip:8080`; set it empty to turn IP detection off. |
| `BACKUP_KEEP_DAYS` | backup | no | Days of nightly dumps to keep, on the host and in Google Drive's `daily/`. Default 14. |
| `GDRIVE_CLIENT_ID` | backup | no | Google OAuth client ID (Desktop app) for off-site copies ([backup-restore.md](backup-restore.md#off-site-copies-on-google-drive)). |
| `GDRIVE_CLIENT_SECRET` | backup | no | Secret of that OAuth client. |
| `GDRIVE_TOKEN` | backup | no | The `token` JSON from `rclone config show gdrive`, in single quotes. Empty keeps dumps on the host only. |
| `BACKUP_PASSPHRASE` | backup | with `GDRIVE_TOKEN` | Encrypts the copies on Drive. Required when `GDRIVE_TOKEN` is set; the backup service refuses to start without it. Keep it in your password manager: without it the Drive copies can't be read. |
| `BACKUP_KEEP_MONTHS` | backup | no | Months to keep the first dump of each month in Drive's `monthly/`. Default 12. |
| `SENTRY_DSN` | api, runner | no | DSN of the `gge-bot-server` Sentry project. Empty turns server-side Sentry off. |
| `VITE_SENTRY_DSN` | web (build) | no | DSN of the `gge-bot-frontend` Sentry project, baked into both apps at build time. Empty turns browser Sentry off. |
| `DOCS_NOINDEX` | web (build) | no | `1` marks every page of `docs.<domain>` noindex, so search engines skip the docs before launch. Empty lets them index it. |
| `SENTRY_AUTH_TOKEN` | web (build secret) | no | Sentry organization token. The web build uploads source maps with it so production stack traces stay readable, then deletes them. Empty skips the upload and builds no source maps. |

## Set inside the compose file (no need to touch)

| Variable | Service | Value |
|---|---|---|
| `DATABASE_URL` | api, runner, migrate | `postgres://gge@postgres:5432/gge`, with the password passed separately as `PGPASSWORD` so any characters work |
| `CLIENT_ORIGINS`, `ADMIN_ORIGINS` | api | `https://app.<DOMAIN>`, `https://admin.<DOMAIN>`. Requests from any other origin get 403. Emailed links point at the first client origin. |
| `DOCS_ORIGINS` | api | `https://docs.<DOMAIN>`. The only origin allowed to `POST /contact`; any other gets 403. Caddy serves it to the docs site as `/api/contact`. |
| `PORT` | api | 3000 (internal) |
| `CENTRIFUGO_CLIENT_TOKEN_HMAC_SECRET_KEY` | centrifugo | The value of `CENTRIFUGO_TOKEN_SECRET` |
| `CENTRIFUGO_CLIENT_ALLOWED_ORIGINS` | centrifugo | `https://app.<DOMAIN> https://admin.<DOMAIN>`, separated by a space. A socket from any other origin is refused. |
| `CENTRIFUGO_CONSUMERS_OUTBOX_POSTGRESQL_DSN` | centrifugo | `postgres://gge@postgres:5432/gge`, with the password passed as `PGPASSWORD`, as for the API |
| `METRICS_PORT` | runner | 9464 (internal) |
| `GGE_DATA_DIR` | runner | `/data`, the `gamedata` volume with items, language and server list |
| `FONT_PATH` | runner | DejaVu Sans, installed in the image |

Development-only switches: `COOKIE_SECURE=false` (api) lets cookies work over plain http; `REFRESH_GAME_DATA=false` (runner) skips downloading game data at boot and the hourly check for a game update. Never set either in production.

The API itself starts without `CENTRIFUGO_TOKEN_SECRET`, as it does under `pnpm dev` when Centrifugo is not installed. It then answers `NOT_IMPLEMENTED` to both `realtime` token calls.

## Email (Resend)

The API sends account email through [Resend](https://resend.com): address verification, password reset, and password-changed notices. Players can't run bots until they verify, so without a working sender new players are stuck. Before the first send, add your sending domain in the Resend dashboard and publish the SPF and DKIM DNS records it shows. Then set `RESEND_API_KEY` and `EMAIL_FROM` in `infra/.env` and recreate the `api` service.

To smoke-test, sign up with `delivered@resend.dev` and check the message in the Resend dashboard. A failed send never breaks a request; it is written to the API log and the audit log as `email.send_failed`.
