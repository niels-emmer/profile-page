# Deployment

Hardening, threat model and CI controls: [SECURITY.md](../SECURITY.md).

## Requirements

- Docker with Compose, or Node.js >= 24 for a local run.
- A reverse proxy that terminates TLS (e.g. Nginx Proxy Manager, Caddy, Traefik).
- An external Docker network shared with the proxy, named in `PROXY_NETWORK`
  (default `proxy-net`).

## Docker

```bash
git clone <repo> profile-page && cd profile-page
cp .env.example .env
# set PROXY_NETWORK in .env to the Docker network your reverse proxy is on
# and set BASE_URL to your public HTTPS origin
docker compose up -d --build
docker compose logs profile-page   # first run prints a generated bootstrap password
# Sign in at /admin with that password — you will be asked to pick your own.
```

The container joins the external network named in `PROXY_NETWORK` and listens on
port `3000`. No ports are published. Point the reverse proxy at
`http://profile-page:3000`.

Create the network once if it does not exist:

```bash
docker network create <name>   # the name you set in PROXY_NETWORK
```

### Reverse proxy (Nginx)

```nginx
server {
    listen 443 ssl;
    server_name example.com;

    location / {
        proxy_pass http://profile-page:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        # Overwrite, do not append, so the app sees a trustworthy client IP.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        # The app ignores client-supplied X-Forwarded-Host; overwrite it anyway.
        proxy_set_header X-Forwarded-Host $host;
    }
}
```

The app reads the **last valid IP** `X-Forwarded-For` entry for rate limiting.
Setting the header with `$remote_addr` (rather than `$proxy_add_x_forwarded_for`)
is the safest configuration, and forwarding the client's `X-Forwarded-For`
header unchanged defeats the rate limit. Set `BASE_URL` (required in production:
the app refuses to start under `NODE_ENV=production` without it) so absolute
URLs and the WebAuthn RP ID/origin never come from request headers. In local
development only, an unset `BASE_URL` falls back to the `Host` header and
`X-Forwarded-Proto`, and `X-Forwarded-Host` is always ignored.

Short links resolve at the site root (`/<slug>`), so keep `location /` proxying
to the app as above. Do not add a catch-all rewrite that takes single-segment
paths away from it.

## Configuration

All configuration is via environment variables (see `.env.example`).

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Listen port |
| `DATA_DIR` | `./data` (`/data` in Docker) | SQLite database, uploads, and site-verification files |
| `ADMIN_PASSWORD` | *(unset)* | Optional: pin the admin password from the environment. When set it wins over a UI change on restart and signs out all sessions; enrolled TOTP/passkeys are preserved. Leave unset to manage the password from the UI. |
| `PROXY_NETWORK` | `proxy-net` | External Docker network shared with your reverse proxy (compose only) |
| `SESSION_SECRET` | *(generated)* | Cookie signing secret. Generated and persisted if unset. |
| `SECURE_COOKIES` | `true` in production | Adds the `Secure` flag to session cookies. Set `false` only for plain-HTTP local development. |
| `BASE_URL` | *(request host, dev only)* | Public origin (e.g. `https://example.com`) for absolute URLs in meta tags/discovery files, short links, and the WebAuthn RP ID/origin. **Required in production (`NODE_ENV=production`)** — the app refuses to start without it. |

By default the admin password is managed from the UI, not the environment: a
fresh install generates a random one-time bootstrap password and prints it once
to the container logs, and the first visit to `/admin` forces a change.
`ADMIN_PASSWORD` is an optional override (see the table above). Forgot it? Reset
from the container, then restart so the app picks it up (this also signs out
every session):

```bash
# Forgot your password? Resets it and clears TOTP + passkeys.
docker exec -it profile-page node src/reset-password.ts
# prints a generated password once — log in and you will be asked to set a new one
# or pick the new password directly (it is not echoed):
docker exec -it profile-page node src/reset-password.ts 'my-new-password'
docker compose restart profile-page

# Forgot your second factor? Clears TOTP + passkeys, keeps the password.
docker exec -it profile-page node src/reset-mfa.ts
docker compose restart profile-page
```

Both commands rotate the session secret, signing out every session.

### Second factors (TOTP and passkeys)

Enable TOTP or add passkeys from the admin **Security** section. They are stored
in `data/profile.db` (`auth.totp_*` columns and the `passkeys` table) and are
**not** part of the content backup archive or seed files. Passkeys are bound to
the WebAuthn RP ID/origin derived from `BASE_URL` (or the request host when
unset) — set `BASE_URL` to your public HTTPS origin and keep the domain stable,
because changing it invalidates enrolled passkeys. Passkey sign-in needs a
browser/device with WebAuthn support over HTTPS (or `localhost`).

## Data and backups

Everything stateful lives in `DATA_DIR`:

```
data/
  profile.db        # SQLite database (profile, links, theme, auth, passkeys)
  uploads/          # avatar, background, and link icons
  root/             # site-verification files served at the site root (e.g. Google)
```

Back up the whole directory. To move an installation, copy `data/` to the new
host and start the container.

### Backup and restore from the admin panel

`/admin` has a **Backup & restore** section:

- **Download backup** produces a `.tar.gz` containing `seed.json` (profile,
  theme, identity, OpenPGP key, links including active short links) and every
  file in `uploads/` — including an uploaded favicon and background images.
- **Restore backup** accepts such an archive, validates it fully, then replaces
  the profile, theme, identity, OpenPGP key, links, and uploaded images. Backups
  made before background images existed still restore: missing background fields
  fall back to defaults. Uploads must be JPEG/PNG/WebP with a matching file
  extension; SVG and disguised files are rejected. The archive is capped at
  50 MB compressed, 48 MB decompressed, 2000 entries, a 1 MB seed, and 16 MB per
  upload. Backups never contain the password, session secret, TOTP secret, or
  passkeys — restore cannot change your login factors.

Restore is destructive: it overwrites the current setup. Download a fresh backup
before restoring an older one. The archive format and validation rules are in
[API.md](API.md#backup-archive-format).

For a filesystem-level backup, copy `data/` directly:

```bash
tar -czf data-backup.tar.gz -C . data
```

## Upgrades

```bash
git pull
docker compose up -d --build
```

On startup the schema is created if missing. **Additive** schema changes are
applied automatically: `openDatabase` checks `PRAGMA table_info` and runs
`ALTER TABLE … ADD COLUMN … DEFAULT …` only when a column is absent (for example
`links.description` for link "more info" text, `links.shortlink` for short
links, `auth.totp_secret` / `auth.totp_enabled` / `auth.totp_last_step` for
second factors, and `auth.must_change` for the bootstrap password flow). The
short-link partial unique index and the `passkeys` table are created on boot as
well. Existing rows keep working with the new columns empty, so an upgrade does
not need a database reset. An existing install still on the retired `changeme`
password is moved into the forced-change flow on the next boot. Back up `data/`
before upgrading anyway.

Seeding is idempotent: once a profile exists, nothing is touched, so your edits
(including deleting every link) survive restarts.

## Resetting

To start over with a fresh default profile:

```bash
docker compose down
rm -f data/profile.db data/profile.db-shm data/profile.db-wal
docker compose up -d
```

To restore personal content, apply a seed file:

```bash
node src/seed.ts data/personal-seed.json
```

## Local development

```bash
npm install
npm run seed      # create the database + demo profile (if empty)
npm start         # http://localhost:3000
npm run dev       # watch mode
npm test          # node:test suite
npm run typecheck # tsc --noEmit
```

Local runs default to `DATA_DIR=./data` and `SECURE_COOKIES=false`. If port 3000
is taken, set `PORT` (e.g. `PORT=3999 npm start`).

## Healthcheck

`GET /health` returns `200 ok`. The image defines a Docker healthcheck against it.
