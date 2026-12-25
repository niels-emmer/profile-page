# profile-page

[![CI](https://github.com/niels-emmer/profile-page/actions/workflows/ci.yml/badge.svg)](https://github.com/niels-emmer/profile-page/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A link-in-bio page that's yours — not a SaaS account.** One link that says
everything about you — your name, your work, and every place to find you — on a
fast, fully responsive page that looks right on any screen. And it's built for
more than human eyes: the same page hands clean, structured information to search
engines, link previews, and AI assistants, so you're represented correctly whether
someone *reads* it, *crawls* it, or *asks* about you. Humans, bots, and agents —
all covered. One small container, one SQLite file, two runtime dependencies, and
no build step. Self-host it behind your reverse proxy, point your domain at it,
and edit everything from a built-in admin panel. It's a drop-in replacement for
LinkStack and hosted link-in-bio services: the same idea, a fraction of the
footprint, and your data stays on your own disk.

<p align="center">
  <img src="docs/screenshot-dark.png" alt="Profile page, dark theme" width="380">
  <img src="docs/screenshot-light.png" alt="Profile page, light theme" width="380">
</p>

| | |
|---|---|
| **Image size** | ~174 MB on disk (~63 MB compressed, linux/amd64) |
| **Runtime deps** | 2 (`hono`, `@hono/node-server`) |
| **Storage** | SQLite (`node:sqlite`) + local uploads |
| **Frontend** | Server-rendered HTML + hand-written CSS. No JS framework. |

## Features

- **Public profile page** at `/` — name, tagline, description, avatar, and link
  buttons.
- **Built-in admin editor** at `/admin` — edit everything from the browser; no
  config files, no redeploys.
- **Custom favicon and per-theme backgrounds** — browser-side resize/convert,
  with fit, position, tiling, scroll, and opacity controls.
  [Details](docs/USAGE.md#favicon-and-backgrounds)
- **Social preview image** — a generated 1200×630 `og:image` card, or upload
  your own. [Details](docs/USAGE.md#preview-image)
- **QR code share** — click your avatar for a scannable QR modal; works without
  JavaScript. [Details](docs/USAGE.md#qr-code-share)
- **Discoverable identity** — optional job title, employer, alumni, expertise,
  and public contact details, published as structured data for search engines
  and AI assistants. [Details](docs/USAGE.md#identity-and-discoverability)
- **Link icons** — Font Awesome classes or uploaded images.
  [Details](docs/USAGE.md#link-icons)
- **Link "more info" cards** — optional safe-Markdown description in a hover
  card. [Details](docs/USAGE.md#link-descriptions)
- **Short links** — a per-link slug such as `your-domain.com/matrix`.
  [Details](docs/USAGE.md#short-links)
- **Drag to reorder** links, with Move up/down buttons for no-JS use.
- **One-click backup & restore** — the whole profile as a `.tar.gz`.
  [Details](docs/DEPLOYMENT.md#backup-and-restore-from-the-admin-panel)
- **Dark and light themes** — default light, dark, or system, plus an optional
  visitor switcher. [Details](docs/USAGE.md#themes)
- **Password managed from the UI** — random one-time bootstrap password
  (printed once to the logs, forced change on first login), change in Security,
  or CLI reset. [Details](docs/DEPLOYMENT.md#configuration)
- **Two-factor authentication and passkeys** — TOTP and WebAuthn sign-in.
  [Details](docs/USAGE.md#two-factor-authentication-and-passkeys)
- **Crawler- and agent-friendly** — `robots.txt`, `sitemap.xml`, `llms.txt`,
  JSON-LD, and site-verification files.
  [Details](docs/USAGE.md#crawler-and-agent-files)
- **Contact exchange** — vCard (`/contact.vcf`), JSON summary
  (`/contact.json`), and a WebFinger probe.
  [Details](docs/API.md#contact-and-discovery-endpoints)
- **OpenPGP key and Web Key Directory** — `/pgp.asc` plus WKD auto-discovery
  for mail clients. [Details](docs/USAGE.md#openpgp-key-and-web-key-directory)
- **Tiny and dependency-light** — two runtime dependencies, no build step.
- **Hardened container** — non-root, read-only root filesystem, `cap_drop: ALL`,
  `no-new-privileges`, 256 MB memory limit, digest-pinned base image, no
  published ports. [Details](SECURITY.md)

Feature-by-feature guides live in the [user guide](docs/USAGE.md).

<p align="center">
  <img src="docs/diagrams/signals.svg" alt="Signal map: the profile page emits to human visitors, link unfurlers, search crawlers, LLMs and AI agents, contact apps, and mail and PGP clients." width="100%">
  <br>
  <sub>One profile, six audiences: what the page emits to each. Generated from <code>docs/diagrams/src/signals.mjs</code>.</sub>
</p>

## Quick start

### Docker (recommended)

```bash
git clone https://github.com/niels-emmer/profile-page.git
cd profile-page
cp .env.example .env
# set BASE_URL to your public HTTPS origin (required in production) and
# PROXY_NETWORK to the Docker network your reverse proxy is on
docker compose up -d --build
```

The container joins the external Docker network named in `PROXY_NETWORK`
(default `proxy-net`) and listens on port `3000`; **no ports are published**.
Point your reverse proxy at `http://profile-page:3000`. If the network does not
exist yet, create it once: `docker network create <name>`.

Once it is running, open `/admin` on your domain to edit your profile — see
[Editing your profile](#editing-your-profile).

### Behind a reverse proxy

Any TLS-terminating proxy works (Nginx Proxy Manager, Caddy, Traefik). It must
share the Docker network named in `PROXY_NETWORK`, and `BASE_URL` must be set to
your public HTTPS origin (the container requires it in production) so absolute
URLs (canonical, `og:url`, sitemap, vCard) and the WebAuthn RP ID are correct.
Nginx config and forwarding notes:
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#reverse-proxy-nginx).

### Local (no Docker)

```bash
npm install
npm run seed      # create the database and demo profile
npm start         # http://localhost:3000
```

Requires **Node.js >= 24** — the app runs TypeScript directly, with no build step.

## Editing your profile

Everything is edited from the built-in admin panel — no config files, no redeploys.

1. Open **`/admin`** on your site (e.g. `https://example.com/admin`, or
   `http://localhost:3000/admin` locally). You are redirected to `/login`.
2. Sign in with the random bootstrap password printed once to the container
   logs on first start (`docker compose logs profile-page`); the first visit to
   `/admin` then asks you to pick your own secure password. You can then add
   two-factor authentication or a passkey in **Security**.
3. Edit and save — changes appear on the public page immediately.

The panel covers **Profile, Identity, Theme, Avatar, Preview, Favicon,
Background, OpenPGP, Links, Backup & restore, and Security** — the
[admin sections table](docs/USAGE.md#admin-sections) lists each one.

Feature guides in [docs/USAGE.md](docs/USAGE.md):
[identity and discoverability](docs/USAGE.md#identity-and-discoverability) ·
[link icons](docs/USAGE.md#link-icons) ·
[link descriptions](docs/USAGE.md#link-descriptions) ·
[short links](docs/USAGE.md#short-links) ·
[favicon and backgrounds](docs/USAGE.md#favicon-and-backgrounds) ·
[two-factor authentication and passkeys](docs/USAGE.md#two-factor-authentication-and-passkeys) ·
[forgot your password or second factor](docs/USAGE.md#forgot-your-password-or-second-factor) ·
[OpenPGP key and Web Key Directory](docs/USAGE.md#openpgp-key-and-web-key-directory) ·
[backup and restore](docs/USAGE.md#backup-and-restore)

## Build, debug, develop

```bash
npm run dev        # watch mode (node --watch)
npm test           # node:test suite
npm run typecheck  # tsc --noEmit
npm run seed       # create the database + demo profile
```

No build step: `src/*.ts` runs directly on Node ≥ 24. Docker build, logs,
`/health`, the `PORT` override, the data directory, and the repo layout are in
[CONTRIBUTING.md](CONTRIBUTING.md#development-details); the source map is in
[docs/governance/architecture.md](docs/governance/architecture.md).

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines. The project deliberately
keeps **exactly two runtime dependencies** — prefer the Node standard library.

## Configuration

All configuration is via environment variables — see `.env.example` and the
[configuration reference](docs/DEPLOYMENT.md#configuration): `PORT`, `DATA_DIR`,
`ADMIN_PASSWORD`, `PROXY_NETWORK`, `SESSION_SECRET`, `SECURE_COOKIES`, and
`BASE_URL`. `BASE_URL` is required when `NODE_ENV=production` (set it to your
public origin); the app refuses to start without it.

## Seeding personal content

On first run the app seeds a demo profile ("Alex Rivera" and a few example links)
so a fresh install isn't empty. Edit it in `/admin`, or replace it wholesale with
a seed file:

```bash
cp personal-seed.example.json data/personal-seed.json
# edit data/personal-seed.json, then:
node src/seed.ts data/personal-seed.json
```

Both live in the gitignored `data/` directory and are never committed. The seed
format and validation rules are in
[docs/API.md#seed-file](docs/API.md#seed-file).

## Security

See [SECURITY.md](SECURITY.md). Highlights: scrypt password hashing with async
verification on the request path, a random one-time bootstrap password with a
forced first-login change, optional TOTP and phishing-resistant passkey sign-in
(hand-written, zero dependencies), replay-protected codes, signed HttpOnly
`SameSite=Lax` cookies, CSRF protection, reserved-attempt rate limiting across
password, second-factor and current-password checks, `BASE_URL` required in
production with `X-Forwarded-Host` ignored, hardened backup restore (magic-byte
and extension checks, SVG rejected, strict size caps), strict `sanitizeCss` /
`isSafeAssetRef` allow-lists, `Cache-Control: no-store` on auth and admin
routes, strict security headers, parameterised SQL, and a non-root, read-only
container. CI runs `npm audit --omit=dev --audit-level=high`, typecheck and
tests with SHA-pinned actions; `main` is branch-protected with CodeQL and
secret scanning enabled.

## Documentation

- [AGENTS.md](AGENTS.md) — entry point for contributors and AI agents
- [docs/USAGE.md](docs/USAGE.md) — admin panel and feature guides
- [docs/governance/](docs/governance/) — invariants, architecture, style guide, UI
  guidelines, testing, workflow, and locked decisions
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — reverse proxy, configuration, backups, upgrades
- [docs/API.md](docs/API.md) — routes, data model, seed format, discovery endpoints
- [docs/diagrams/](docs/diagrams/) — generated Excalidraw diagrams and their sources
- [SECURITY.md](SECURITY.md) — threat model and hardening
- [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md) — bundled assets and licenses
- [CONTRIBUTING.md](CONTRIBUTING.md) — development setup, checks, guidelines

## Credits

- **Design inspiration:** [LinkStack](https://linkstack.org/) (MIT). The public
  page reimplements its look from scratch — no LinkStack code is copied; the
  verified-badge SVG is the one LinkStack asset (see
  [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md)).
- **Fonts & icons:** [Inter](https://rsms.me/inter/) (OFL 1.1),
  [Font Awesome Free 6.7.1](https://fontawesome.com/) (icons CC BY 4.0, fonts
  OFL 1.1, code MIT), and [Simple Icons](https://simpleicons.org/) (CC0 1.0).
- **Built with:** [Hono](https://hono.dev/) and
  [@hono/node-server](https://github.com/honojs/node-server) (MIT), plus
  Node.js and its built-in `node:sqlite`.
- **Agentic build by:** [OpenCode](https://opencode.ai), DeepSeek V4.1 Flash.
- **PR triage:** incoming and Dependabot pull requests are handled with
  **Marvin**, a Nanoclaw agent.
- **Diagrams:** generated with the `excalidraw-diagrams` tooling in
  `docs/diagrams/tools/` and rendered with `@excalidraw/cli` (MIT).
- **Dev tooling:** TypeScript (Apache-2.0) and `@types/node` (MIT).
- Full third-party details: [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).

## License

MIT — see [LICENSE](LICENSE).
