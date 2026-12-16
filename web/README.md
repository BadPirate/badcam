# badcam web

Receives Tesla camera clips from the Pi (`usb-badcam/`), indexes them in MySQL, stitches the four cameras into one 2x2 video per event with ffmpeg, and serves an owner-only viewer that works on a phone and in the Tesla browser (parked).

Stack: Node 24, pnpm 10, Next.js 16 (App Router, standalone output), Prisma 7 with the MariaDB driver adapter, Tailwind 4, the shared `@kaperkunde/*` packages. The wire protocol is in the [root README](../README.md#protocol).

## Local development

```bash
cd web
pnpm install
cp .env.example .env            # then edit: database URL, OWNER_PASSWORD, SESSION_SECRET, DATA_DIR
pnpm prisma generate            # the client goes to lib/generated (not committed)
pnpm prisma migrate deploy      # or `migrate dev` while changing the schema
pnpm dev                        # http://localhost:3100
```

You need a MySQL or MariaDB database, plus `ffmpeg` and `ffprobe` on the path (and the DejaVu Sans font for the burned-in labels; override the path with `FONT_FILE`). The quickest database is the bundled one: `MYSQL_PASSWORD=... MYSQL_ROOT_PASSWORD=... OWNER_PASSWORD=... SESSION_SECRET=... docker compose -f docker-compose.local.yaml up`.

Create a device token, make test footage and push it:

```bash
pnpm -s tsx scripts/create-device.ts mycar                 # prints the token once
bash scripts/make-fixtures.sh ./fixtures                   # two fake Sentry events
pnpm -s tsx scripts/push-fixtures.ts ./fixtures http://127.0.0.1:3100 <token>
```

Checks: `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test && pnpm build`. The integration test in `lib/integration.test.ts` runs when `DATABASE_URL` is set (or `.env` exists) and ffmpeg is installed; it uses its own temporary data directory and cleans up its rows.

## Environment

| Variable                                                          | Default     | Meaning                                                                                                          |
| ----------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                    | required    | `mysql://user:password@host:3306/database`                                                                       |
| `OWNER_PASSWORD`                                                  | required    | the one viewer password, at least 12 characters                                                                  |
| `SESSION_SECRET`                                                  | required    | signs the session cookie, at least 32 characters (`openssl rand -base64 48`)                                     |
| `DATA_DIR`                                                        | `/data`     | clips live here (one volume)                                                                                     |
| `RETAIN_SENTRY_DAYS` / `RETAIN_SAVED_DAYS` / `RETAIN_RECENT_DAYS` | 90 / 0 / 7  | delete an event this long after it started; 0 keeps forever                                                      |
| `RETAIN_ORIGINALS_DAYS`                                           | 14          | delete the original clips this long after a successful stitch; 0 keeps them                                      |
| `MIN_FREE_GB`                                                     | 5           | the disk guard frees space below this; uploads get 507 below 1 GiB                                               |
| `STITCH_FPS` / `STITCH_CRF`                                       | 24 / 26     | output frame rate and quality                                                                                    |
| `STITCH_MIRROR`                                                   | `none`      | `back` or `rear_all` flips rear-facing cameras                                                                   |
| `HIGHLIGHT`                                                       | `false`     | also make a motion-only highlight video                                                                          |
| `FONT_FILE`                                                       | DejaVu Sans | font for the labels                                                                                              |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE`                         | unset       | mail server; `SMTP_SECURE=true` for implicit TLS (port 465)                                                      |
| `SMTP_USER` / `SMTP_PASSWORD`                                     | unset       | credentials (used only when both are set)                                                                        |
| `SMTP_FROM` / `SMTP_REPLY_TO`                                     | user        | sender, e.g. `Badcam <badcam@example.com>`, and an optional reply-to                                             |
| `NOTIFY_TO`                                                       | unset       | default recipients, comma-separated                                                                              |
| `PUBLIC_URL`                                                      | unset       | base URL for links in mail and the Tesla and MCP setup, e.g. `https://badcam.example.com`; MCP is off without it |
| `SETTINGS_SECRET_KEY`                                             | unset       | base64 of 32 bytes (`openssl rand -base64 32`); seals the stored SMTP password, Tesla secret, key and tokens     |
| `TESLA_CLIENT_ID` / `TESLA_CLIENT_SECRET`                         | unset       | Tesla Fleet API app credentials (see Tesla Fleet API); overridable in Settings                                   |
| `TESLA_REGION`                                                    | `eu`        | `eu` or `na`: the Tesla account's region, not the car's (a US-made account is `na` even with the car in Europe)  |

The app refuses to start in production when a secret is missing or short, the database schema is behind the build, or `DATA_DIR` is not writable.

### Retention is edited on the website

The five retention values (Sentry, saved and recent days, originals-after-stitch days, free-space floor) live in the database as a single settings row and are edited under Settings (owner only; whole numbers from 0, and 0 keeps forever or turns the rule off). The environment variables above only seed the row the first time it is read; after that the database wins. Settings also lists what the next nightly run would prune. Starred events are never pruned. A RECENT hour that is still only on the device is pruned by the same age rule (its row is removed; the device keeps the files until its own retention deletes them).

### Email notifications

Mail is sent through `@kaperkunde/mail` (nodemailer). With no `SMTP_HOST` (environment or Settings) nothing is sent in production and Settings says "Not configured"; in development and tests mail goes to Mailpit on `localhost:1025`. Under Settings > Email the owner can override each SMTP field (empty uses the environment value), set the recipients (default `NOTIFY_TO`), send a test email, and switch notifications on or off: Sentry event ready, saved clip ready, a daily summary (time in Europe/Amsterdam, optionally skipped when nothing happened) and device alerts (low battery, low card space, not seen for N hours, USB drive not connected to the car (the Pi reports `usb_stuck` in its ping); off by default, one mail per problem until it clears). The SMTP password is write-only and stored sealed with `SETTINGS_SECRET_KEY`; without that key the password can only come from `SMTP_PASSWORD`. A failed event mail is retried every 15 minutes for 24 hours. Event mails link to the event page; the poster image is not attached because the mail library cannot attach files.

### Tesla Fleet API

The site can show a Tesla's data and send it commands through Tesla's official Fleet API (Settings > Tesla Fleet API, and the Vehicles page; owner only). It is built for a pre-2021 Model S/X, which does not support the signed Vehicle Command Protocol and takes plain REST commands. The command client (`lib/fleet/client.ts`) has a swappable transport, so a `tesla-http-proxy` transport can be added for newer cars; until then a car that demands signed commands shows a clear message.

Cost: Tesla gives about $10 per month of discount for personal use and bills per call (about $0.002 per `vehicle_data`, $0.001 per command, $0.02 per wake: third-party figures, check developer.tesla.com). So nothing polls: data is fetched when you press Refresh data, cached in the database with its age, and the car is woken only by the Wake button. The vehicle list does not wake the car. There is no streaming (Fleet Telemetry is not supported on this car).

Secrets (client secret, private key, tokens) are stored sealed with `SETTINGS_SECRET_KEY`, so set that first. Values below use your `PUBLIC_URL`; the Settings page shows them ready to copy.

One-time setup (only the owner can do these):

1. Set `PUBLIC_URL` (for example `https://badcam.example.com`; it must be reachable from the internet over HTTPS) and `SETTINGS_SECRET_KEY`, deploy, and sign in.
2. On [developer.tesla.com](https://developer.tesla.com) create an application (Dashboard > Create application; it is free for personal use). Origin / allowed origin: `https://<your domain>`. Redirect URI: `https://<your domain>/api/tesla/callback`. Scopes: `openid`, `offline_access`, `vehicle_device_data`, `vehicle_location`, `vehicle_cmds`, `vehicle_charging_cmds`. Copy the client id and secret into Settings > Tesla Fleet API (or `TESLA_CLIENT_ID`, `TESLA_CLIENT_SECRET`, `TESLA_REGION`). The region is where the Tesla account lives, not where the car is: an account made in the US is NA even with the car in the Netherlands. If Refresh vehicle list says the account is in another region (Tesla's HTTP 421), set Region to that one, press Register with Tesla again and Reconnect Tesla account (the token is issued for one region). The developer.tesla.com dashboard asks you to turn on multi-factor authentication on the Tesla account first.
3. Settings > Generate key pair (or just press Register; it creates one). The public key is then served, without sign-in, at `https://<your domain>/.well-known/appspecific/com.tesla.3p.public-key.pem`. Open it in a browser to check.
4. Settings > Register with Tesla. This gets a partner token and registers your domain in the EU region. Registration must be repeated per region and after changing the domain.
5. Settings > Connect Tesla account, sign in with the Tesla account that owns the car and grant all scopes. Tokens refresh automatically (refresh tokens rotate; the new one is stored every time) and last about 3 months of non-use.
6. Open Vehicles, Refresh vehicle list, then Wake (if asleep) and Refresh data.

Pairing the virtual key (`https://tesla.com/_ak/<your domain>`, opened on a phone with the Tesla app) is not needed for a pre-2021 Model S/X with REST commands. It is only needed for newer cars, which also need a signed-command proxy that this app does not include yet.

Disconnect removes the stored tokens here; it does not revoke the grant at Tesla (do that at `https://auth.tesla.com/user/revoke/consent`). Tokens, secrets and full VINs are never logged. Commands are rate limited (20 per minute, 3 wakes), and unlock and opening the trunk or frunk ask for confirmation.

### MCP server

badcam is an MCP server, so an assistant (Claude, an MCP gateway, any MCP client) can read your footage status and your Tesla and send it commands, for you only. Every install is its own server, for its own owner and car: there are no accounts, and the badcam password is the only login.

Connect a client to `https://<your domain>/mcp` (Streamable HTTP; Settings > MCP server shows the address). It needs `PUBLIC_URL` set to that domain over HTTPS, and Tesla connected under Settings for the vehicle tools.

On first connect the client finds the sign-in by itself (OAuth 2.1: the `WWW-Authenticate` challenge, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, dynamic client registration or a client metadata URL, PKCE). Your browser opens badcam's login page: enter the badcam password, then the consent page shows the app and what it asks for. Untick what you do not want it to have and press Approve. The app gets an access token for an hour and a refresh token (60 days, renewed with use). Settings > MCP server lists the connected apps; Disconnect takes an app's access away at once (every request checks the consent again).

| Scope             | What it allows                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `badcam:read`     | `list_events` (recent events, upload and stitch status, links to the site), `get_device_status` (the Pi's last ping)                                 |
| `vehicle:read`    | `list_vehicles`, `get_vehicle_data` (the cached data with its age; `refresh` asks Tesla, never wakes the car)                                        |
| `vehicle:command` | `wake_vehicle`, `set_climate`, `set_temperature`, `set_charge_limit`, `set_charging`, `set_sentry_mode`, `lock_vehicle`, `honk_horn`, `flash_lights` |
| `vehicle:unlock`  | `unlock_vehicle`, `open_trunk`, `open_frunk`; each also needs your approval on the site every time (below)                                           |
| `offline_access`  | a refresh token, so the app stays connected without signing in every hour                                                                            |

A tool the token's scopes do not cover is not listed, and calling it answers 403 `insufficient_scope`, so the client can ask you for more. Unlock, trunk and frunk answer first with a link to `/confirm/<id>` on this site; open it (signed in), check the app and car, and approve. The app then calls again and the command is sent once; a request lapses after ten minutes. Honk and flash are marked destructive to the client but need no approval. Vehicle commands share the Vehicles page's limits (20 a minute, 3 wakes), and Tesla's errors come through as they read there (asleep, wrong region, signed commands required).

How it is built: Better Auth (`lib/auth/oauth.ts`, via `@kaperkunde/auth`) is the OAuth server, with its tables (`auth_*`) in the same database; it holds exactly one user, the owner, and the login page starts its session only after checking `OWNER_PASSWORD` (`lib/auth/owner-bridge.ts`). Its secret is derived from `SESSION_SECRET`: changing that secret signs everyone out of MCP, and you must also empty `auth_jwks` (its signing keys are encrypted with it). The tools are in `lib/mcp/tools.ts` (`@kaperkunde/mcp`). Tokens, tool arguments and answers are never logged; the log has `[mcp]` lines with the tool, the outcome and the time.

## How it works

- **Upload** (`lib/upload/receive.ts`): chunks are streamed to `DATA_DIR/incoming/<device>/<hash>.part`, verified by sha256 on the last chunk, then renamed into `DATA_DIR/originals/<device>/<path>`. Re-sending a finished file is a no-op, a wrong offset answers 409 with the real one, and files of events the owner deleted count as complete so the Pi never re-uploads them. There is deliberately no `proxy.ts` or middleware: request bodies stream straight to disk.
- **Timestamps** are car-local with no zone. They are stored as if UTC and always shown as written by the car.
- **Stitching** (`lib/stitch/`): when the Pi reports an event complete (or 30 minutes after its last upload), each camera-minute becomes a 1280x960 2x2 segment (H.264, labels and clock burned in, a missing camera becomes a black tile), the segments are joined without re-encoding into `event.mp4`, and a poster is taken from `thumb.png` or a frame near the trigger. One ffmpeg runs at a time, niced.
- **Jobs** run inside the app (`lib/jobs/`), once per run even with several replicas: `stitch-sweep` every 5 minutes, `retention` daily at 03:17 Europe/Amsterdam, `disk-guard` hourly. Starred events are never removed (see Retention above). Deleting an event leaves a small tombstone row for 60 days.
- **Auth**: one owner password and a signed 30-day cookie for the viewer; per-device bearer tokens (shown once under Settings, stored as sha256) for the Pi.

## Deploying (generic, Docker Compose)

1. Create a database and user on a MySQL 8 or MariaDB server, or use `docker-compose.local.yaml`, which brings its own MySQL.
2. Point your platform at this directory (`web/`) with `docker-compose.yaml`. The `migrate` service applies migrations and exits; `web` starts after it succeeds. Make the database reachable from both services under the host name used in `DATABASE_URL`.
3. Set `DATABASE_URL`, `OWNER_PASSWORD`, `SESSION_SECRET` (and any optional overrides). Route your domain to container port 3000; TLS terminates at the proxy.
4. Keep the `badcam-data` volume persistent and never rename its key after the first deploy. Size it for your retention settings (a Sentry event is roughly 1 GB of originals for 14 days, then about 10 MB per minute).
5. Do not add external schedulers; the in-app jobs are enough. The log shows `[scheduler] Started: stitch-sweep, retention, disk-guard` at boot.
6. Open the site, sign in, add a device under Settings, and put the site URL and the token in the Pi's config. Smoke-test with `push-fixtures.ts`.

Swapping the default database: `docker-compose.yaml` expects an external database, `docker-compose.local.yaml` bundles one. To switch which one a platform picks up by default, rename the files; nothing else changes.
