# Security model

What we tell players about their data is the published privacy policy, `apps/site/src/content/legal/privacy.md`. A change to what is stored, for how long, or who receives it must update that page in the same pull request. If the meaning changes, move `LEGAL_VERSION` (`packages/contracts/src/legal.ts`) and the `version` of all three legal pages, which asks every player to accept again.

## Who can see what

| Data | Players | Admins | API process / database | Runner |
|---|---|---|---|---|
| Their own game accounts, status, logs | yes | yes (all accounts, no passwords) | yes | yes |
| Other players' accounts | no | yes | yes | yes |
| Game passwords | write-only | no | sealed bytes only | yes (opens them to log in) |
| Proxy URLs and their credentials | no | write-only; they see `scheme://host:port` | sealed bytes, and `scheme://host:port` | yes (opens them to connect) |
| Panel passwords | no | no | argon2id hashes | no |
| Session tokens | their own cookie | their own cookie | SHA-256 only | no |
| Admin authenticator secrets | no | shown once, at setup | encrypted bytes, and the key that opens them | no |
| Admin recovery codes | no | shown once | SHA-256 only | no |

Game passwords and proxy URLs are sealed with an X25519 public key (HKDF-SHA256, AES-256-GCM). The API holds only the public key; only the runner holds `SEAL_PRIVATE_KEY`. A stolen database or API host does not reveal game passwords or proxy credentials. A stolen runner host plus database does: protect the runner host and the key as the most sensitive parts of the deployment.

## Admin two-factor sign-in

A stolen admin password alone does not open the admin app. Every admin sign-in takes the password and then a second factor: a 6-digit code from an authenticator app (TOTP, RFC 6238), or a recovery code. The player app is unchanged, so an admin signs in there with the password alone and gets a player session.

- **First sign-in.** An admin with no authenticator is shown a QR code and a setup key after the password. The first correct code turns two-factor sign-in on and shows 10 recovery codes once.
- **The password step starts no session.** It sets a 5-minute `gge_admin_mfa` cookie (`HttpOnly`, `SameSite=Strict`, sent only to `/admin/rpc`) that the code step must present. A new password step replaces the older one.
- **Wrong codes.** 5 wrong codes end the attempt and the admin starts again from the password. Across attempts, 10 wrong codes in 15 minutes lock that admin's code step until the window ends. Someone who knows the password can use this cap to keep the admin out, so treat a locked code step as a sign that the password leaked.
- **Replay.** A code works once. The API accepts the codes for the previous, current and next 30-second step, then refuses that step and every older one.
- **Recovery codes.** Each works once. Using one writes `auth.recovery_code.used` to the audit log and emails the admin. An admin makes a new set under **Settings** in the admin app with a current code; the old set stops working.
- **Storage.** Secrets are encrypted with `TOTP_ENCRYPTION_KEY` (AES-256-GCM, bound to the user ID). Unlike game passwords, the API can open them, because it must check codes. A stolen database without the key reveals no secret. Recovery codes are stored as SHA-256 hashes.

### Reset an admin who lost their authenticator

If another admin can sign in, they click **Reset 2FA** on the **Users** page. Otherwise, run the command on the host:

```sh
docker compose --env-file infra/.env -f infra/docker-compose.yml exec api \
  node apps/api/src/cli/reset-2fa.ts --username yourname
```

Both delete the admin's authenticator and recovery codes and end their admin sessions. Their player sessions stay. At the next admin sign-in they set up a new authenticator. Both write `admin.user.totp_reset` to the audit log; the command's entry has no actor and `via: cli`. An admin can't reset their own in the app.

The reset removes the second factor, so the password is all that guards the account until the admin enrolls again. Have them sign in straight away.

### Upgrading from a version without two-factor sign-in

Set `TOTP_ENCRYPTION_KEY` before you deploy; the API refuses to start without it. The migration signs every admin out once. Each admin then signs in with the password and sets up an authenticator. Until an admin does, their password alone is enough to enroll, so have every admin sign in soon after the upgrade.

## Requests

- Two separate apps on separate origins (`app.` and `admin.`), with separate session cookies (`gge_session`, `gge_admin`). A player session never authenticates an admin call.
- Cookies are `HttpOnly`, `Secure`, `SameSite=Lax`. Every RPC call must carry an `Origin` from the allowlist (`CLIENT_ORIGINS` or `ADMIN_ORIGINS`) or it gets 403.
- Sign-in answers a wrong password and an unknown user identically, in the same time. Every attempt counts toward a per-IP cap (100 per 15 minutes). Only failed attempts count toward the per-username caps: 10 per 15 minutes from one IP, and 50 per 15 minutes across all IPs. A stranger guessing from their own IP can't lock the owner out; a guesser spread over many IPs can, for up to 15 minutes. A successful sign-in clears that IP's failures.
- Sign-in accepts a username or an email; usernames can't contain `@`, so the two never collide. An email matches the way sign-up uniqueness does (case, and dots and `+tags` for Gmail and similar providers), so any spelling of the address works.
- A password change in Settings has its own cap on wrong current passwords (10 per 15 minutes per account), so failed sign-ins never block it.
- Sign-up is open and always creates a player, never an admin. Every new address must be verified by link. Until it is, the player can sign in, resend the link and change the address, but every account, bot, server and plugin procedure answers `FORBIDDEN`. Sign-up is rate-limited per IP. Admins are made with `create-admin` or the admin app's role toggle.
- Email links carry a random 32-byte token. Only its SHA-256 is stored, a token works once, a new request replaces older ones, and it dies if the account's email changed after it was issued. Verification links last 24 hours, reset links 1 hour, and links that confirm a new email 1 hour.
- Password reset is offered only for verified addresses and answers the same for every address. Requests are throttled per IP and per address (3 per 15 minutes). A reset, or a password change in Settings, ends sessions (all of them for a reset, all but the current one for a change) and sends a notice email. Admins reset through the player app's forgot-password page.
- A user can set their email freely until it is confirmed, so a typo at sign-up can be fixed from the confirm-your-email page. The new address gets a fresh link and the old link stops working. A confirmed email is changed under **Settings** ([Account self-service](#account-self-service)).
- Every account query is scoped to the signed-in owner. Integration tests break the ownership filter and the Origin check on purpose to prove they are enforced.
- Input is validated by the contract's Zod schemas; output is shaped by them too, so fields the contract doesn't declare are never sent.
- Disabling a user or changing their role ends their sessions at once; disabling also stops their bots. A demoted admin keeps their authenticator, so promoting them again doesn't ask them to enroll.
- Every admin action and every account start, stop, create, update and remove is written to the audit log with its actor.

## IP language detection

When a visitor's language is "Automatic", the API asks the internal `geoip` service for the country of their IP. The IP is processed in memory for that request only. It is never written to the database or to a log. The lookup cache keeps a SHA-256 of the IP, not the IP, for up to 24 hours. Only the resulting language is stored, on a signed-in user's row, and in the data export. The service has no public route and no `dokploy-network` access. If it is down or slow (300 ms limit), the API answers from the browser's `Accept-Language`. `i18n.detect` is public and capped at 60 calls per minute per IP.

The sign-up audit entry and the session row already hold the IP for abuse handling; detection adds nothing to them.

## Account self-service

A player does these three things under **Settings**, without an admin. Each one that changes or deletes the account asks for the password again. Wrong passwords have their own cap per action (10 per 15 minutes per account), apart from the sign-in caps.

### Change a verified email

1. The player enters the new address and the password. The API refuses a disposable address, the current address, and an address that another account already has in any spelling. The last refusal reveals that the address is registered, as sign-up does.
2. The API emails a confirm link to the new address. The link works for 1 hour. The API also emails a notice to the old address. The notice carries no link, so a person who reads only the old inbox can't finish the change.
3. Opening the link sets the new address, marks it verified, and ends every session the user has, in both apps and including the browser that opened the link. The email is a sign-in name, so the user signs in again with the new address. The old address gets a second email that says the change happened.

The account keeps the old address until step 3. The link works only while the account still has the address that the link was issued against, so a link from before a later change is dead. If another account takes the new address before step 3, the link is refused and nothing changes. Requests are capped at 3 per 15 minutes per account. The audit log records `account.email.change_requested` and `account.email.changed`, without either address.

### Download your data

**Download my data** returns one JSON file: the profile, the game accounts with their settings, schedule, and status, the plugin settings, the run history, the newest 500 log lines of each account, the ban reports, the reports of accounts removed in the last 14 days, the notifications, and the audit entries where the player is the actor. It also holds the player's licence history: the licences they held, used or bought, each with its state and code, their purchases, and their points history. A ban report holds the log lines from before the ban and is kept for a year, so its lines outlive the normal log retention. The file holds the newest 500 lines of each report, as the app does of each account. We keep more than that for up to 48 hours, so a player who asks for everything we hold about them gets the rest by hand. The file leaves out the proxy, the runner's own settings, and the runner version of a report. The file never contains a game password, sealed or not, the panel password hash, an admin's note, or a payment provider's reference. A player can download once every 10 minutes.

### Delete your account

The player enters the password and types the username. In one transaction, the API:

- sets `meta` to null on every audit entry where the user is the actor,
- deletes the user, which cascades to their sessions, game accounts, plugin settings, logs, runs, ban reports, reports of removed accounts, and notifications,
- queues a `disconnect` so Centrifugo closes their sockets,
- writes an `account.deleted` audit entry with no actor, whose `meta` holds only the old user ID.

The runner stops the deleted accounts' bots at its next reconcile, which the delete triggers. A verified address gets a confirmation email. The username and the email can be registered again at once.

The only active admin can't delete their own account. Make another user an admin first.

**What the audit log keeps.** The user's entries stay, with their action, target, and time, but with no actor and no `meta`. `meta` is where sign-up stores the IP address and the canonical email. The API clears all of `meta` instead of removing named keys, so a key that a later version adds is erased too. For a deleted admin, the cost is that the details of their admin actions, such as the bot limit they set, are lost. Entries that other people wrote about the user keep the user's ID as the target. Entries are pruned after `AUDIT_RETENTION_DAYS`. Backups made before the deletion still hold the account until they expire.

## Payments

Players pay on Paystack's own checkout page. Card details go to Paystack and never reach the API, the database or a log. For each purchase the API stores the package, the price and currency, Paystack's transaction reference and the status.

- **Verified through the API.** A purchase is delivered only after the API asks Paystack's verify endpoint about the reference, with the secret key, and Paystack answers `success` for exactly the purchase's amount and currency. Nothing the browser sends back, and nothing in a webhook body except the reference, is trusted.
- **Signed webhooks.** `POST /webhooks/paystack` must carry `x-paystack-signature`: the hex HMAC-SHA512 of the exact request body under the secret key. The API compares it in constant time and answers 401 to anything else. The route has no Origin check, because Paystack's servers send no Origin; the signature takes its place.
- **Delivered once.** A lock on the purchase row makes a webhook and a return-page confirm that arrive together take turns. The second finds the purchase delivered and changes nothing.
- **Left for an admin.** A success for another amount or currency marks the purchase failed and writes `billing.paystack.amount_mismatch` to the audit log. A payment whose buyer deleted their account is marked paid, delivers nothing, and writes `billing.paystack.paid_without_buyer`. Settle both by hand in the Paystack dashboard.
- **The secret key** is only in the API's environment. With it, someone can read your transactions and sign webhooks the API accepts. If it leaks, roll it in the Paystack dashboard and deploy the new one.

## Live updates

The browser gets status changes and log lines from Centrifugo over a websocket at `/connection/websocket`. The socket carries no cookie. Two kinds of token, both signed by the API with `CENTRIFUGO_TOKEN_SECRET` (HS256) and valid for 15 minutes, decide what a socket can see.

- **Connection token** (`realtime.connectionToken`). It names the signed-in player. Centrifugo lets a socket subscribe to `personal:user#<userId>` only when the ID matches the token, so a player can't read another player's status events.
- **Subscription token** (`realtime.subscriptionToken`). It names one `bot:<accountId>` channel, which carries that account's log lines. The API signs one only for the account's owner. It answers `NOT_FOUND` for another player's account exactly as it does for an account that doesn't exist.
- Both need a signed-in player with a verified email. The app asks for a new token before the old one expires, and a session that has ended doesn't get one.
- **A session that ends loses its sockets at once.** Sign-out, a password change or reset, a confirmed email change, an account deletion, an admin's **Revoke sessions**, a role change, and disabling a user each queue a `disconnect` for that user in the same transaction. Centrifugo closes every socket the user has. A browser that is still signed in reconnects with a new token. A browser whose session ended gets `UNAUTHORIZED`, stops, and shows the sign-in page.
- If Centrifugo is down when the session ends, the `disconnect` waits in the outbox. If Centrifugo stays down for more than an hour, the runner deletes the row. The browser can then reconnect with the token it already has until that token expires, at most 15 minutes after the API signed it.
- Centrifugo's HTTP API and admin UI are off. The only way to publish is a row in `centrifugo_outbox`, so publishing needs database access.

## Host

- Only Caddy publishes ports (80, 443). Postgres, Prometheus, the runner and the metrics endpoints are on the internal Compose network.
- Caddy sets HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`, a strict referrer policy and a permissions policy.
- Containers run as the unprivileged `node` user.
- `.dockerignore` keeps `user.db`, `ggeConfig.json`, `credentials/` and local data out of images.

## Known limits

- Discord: a player can use a channel only after they verify it. The bot posts a six-digit code in the channel and the player types it back. The code lasts 10 minutes and allows 5 wrong tries. The bot posts at most 3 codes an hour for one player and 5 an hour in one channel, from all players together. A code it couldn't post counts toward neither. A player who has had no code in a channel that hour still gets one there when the channel is at its 5, so other players can't use up the limit to lock them out. That bounds one channel to 5 codes an hour plus one for each other player who asks. A player whose codes Discord refused 10 times in an hour can ask for no more that hour, which bounds how many channels one player can probe. A site with no Discord bot set up counts toward none of these. Verification proves the player can read that channel. It does not prove they manage the server, and it does not stop a player who can read a channel in a server from using it. A channel that was saved before verification began was trusted once, when migration 0035 ran, and so is each channel the legacy importer brings in. Bot messages go out with mentions turned off. Only the incoming-attack alert pings, and only the defending member and, when the player turned that option on, `@everyone`. Relayed game chat never pings. Add the Discord bot only to servers whose members you trust with that.
- Rate limits are in memory in the single API process; running two API replicas would split them, and a restart clears them.
- An admin who never signed in after two-factor sign-in arrived, or who was just reset, is guarded by the password alone until they enroll.
- There is no automatic re-seal for key rotation ([backup-restore.md](backup-restore.md)).
- Botting breaks Goodgame Empire's terms of service. Accounts can be banned; the runner stops a banned account and never retries it on its own.
