# Deployment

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
docker compose up -d --build
# First run: sign in at /admin with the bootstrap password "changeme" — you
# will be asked to pick your own secure password.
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
    }
}
```

The app reads the **last** `X-Forwarded-For` entry for rate limiting. Setting the
header with `$remote_addr` (rather than `$proxy_add_x_forwarded_for`) is the
safest configuration.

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
| `BASE_URL` | *(request host)* | Public base URL for absolute URLs in meta tags and discovery files. |

By default the admin password is managed from the UI, not the environment: a
fresh install starts with the bootstrap password `changeme` and the first visit
to `/admin` forces a change. `ADMIN_PASSWORD` is an optional override (see the
table above). Forgot it? Reset from the container, then restart so the app picks
it up (this also signs out every session):

```bash
# Forgot your password? Resets it and clears TOTP + passkeys.
docker exec -it profile-page node src/reset-password.ts
docker compose restart profile-page
# resets to "changeme" — log in and you will be asked to set a new one
# or pick the new password directly:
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
  fall back to defaults. Backups never contain the password, session secret,
  TOTP secret, or passkeys — restore cannot change your login factors.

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
links, and `auth.totp_secret` / `auth.totp_enabled` / `auth.totp_last_step` for
second factors). The short-link partial unique index and the `passkeys` table
are created on boot as well. Existing rows keep working with the new columns
empty, so an upgrade does not need a database reset. Back up `data/` before
upgrading anyway.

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
