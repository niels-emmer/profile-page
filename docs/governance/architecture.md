# Architecture

A map of the system: how a request flows, where state lives, and where to add
code. Read this before making a structural change.

## Overview

`profile-page` is a **server-rendered, single-user** link-in-bio app:

- One small Node process (Hono) serving HTML, one hand-written CSS file per
  surface (plus the bundled Font Awesome stylesheet), and a little
  progressive-enhancement JS.
- One SQLite database (`node:sqlite`) plus an uploads directory.
- No build step, no frontend framework, two runtime dependencies.
- Deployed as a hardened container behind a TLS-terminating reverse proxy.

## Runtime topology

```
Browser ──HTTPS──▶ reverse proxy ──proxy-net──▶ profile-page:3000
                                                   │
                                     ┌─────────────┴─────────────┐
                                     │  node src/server.ts        │
                                     │  ├─ ./data/profile.db      │
                                     │  └─ ./data/uploads/        │
                                     └────────────────────────────┘
```

The container publishes **no host port**; the proxy reaches it by container name
on the external network named in `PROXY_NETWORK` (default `proxy-net`).

## Source map

```
src/
  server.ts     bootstrap: loadConfig → openDatabase → ensureSeeded → ensureAuth → createApp → serve
  app.ts        createApp(deps) factory — all routes, security headers, auth guard, static assets
  config.ts     env parsing (PORT, DATA_DIR, ADMIN_PASSWORD, SESSION_SECRET, SECURE_COOKIES, BASE_URL required in production)
  db.ts         schema + queries (profile, links, settings, auth) + ensureSeeded
  defaults.ts   DEFAULT_PROFILE / DEFAULT_BACKGROUND / DEFAULT_THEME / DEFAULT_LINKS / DEFAULT_SEED
  types.ts      domain types: Profile, Link, NewLink, ThemeSettings, BackgroundSettings, ThemeMode, SeedFile
  auth.ts       scrypt hashing (sync + async), HMAC session tokens, expiring auth/challenge
                tokens, CSRF, bounded RateLimiter, ensureAuth, generateBootstrapPassword
  totp.ts       RFC 6238 TOTP (base32, SHA-1, 6 digits, 30s, ±1 drift, replay rejection) + otpauth URI
  webauthn.ts   dependency-free WebAuthn: CBOR decoder, COSE→JWK (ES256/RS256/EdDSA),
                registration/assertion verification (challenge, origin, RP ID, UV, counter)
  validate.ts   shared input validation (URLs, asset refs, enums, hex colours, opacity,
                short-link slugs and reserved paths)
  render.ts     renderProfilePage, renderLoginPage, renderSetPasswordPage, renderAdminPage, discovery files,
                escapeHtml (re-exported), sanitizeCss, backgroundValue (per-theme layered background)
  html.ts       escapeHtml, shared by the page and markdown renderers
  markdown.ts   dependency-free markdown subset for link descriptions (no HTML, links, or images)
  qr.ts         dependency-free QR Code encoder (byte mode, level M) → module matrix + SVG path
  colors.ts     COLOR_SCHEMES presets, readableTextColor, shade, generateGradient
  upload.ts     detectImageType (magic bytes), saveImage, deleteUpload
  pgp.ts        ASCII-armor + packet parsing, WKD hashes (zbase32/SHA-1)
  tar.ts        dependency-free ustar reader/writer
  backup.ts     buildBackup / restoreBackup
  seed-file.ts  parseSeed / validateSeed / applySeed
  seed.ts       CLI: `node src/seed.ts [seed.json]`
  reset-password.ts CLI: `node src/reset-password.ts [new-password]` — resets the admin password (generates and prints one if omitted), clears TOTP + passkeys, and rotates the session secret
  reset-mfa.ts  CLI: `node src/reset-mfa.ts` — clears TOTP + passkeys (keeps the password) and rotates the session secret
public/
  css/style.css      public page (reimplements the LinkStack/Skeleton look)
  css/admin.css      admin UI (shadcn-inspired dark theme, hand-written)
  css/fontawesome.css Font Awesome Free 6.7.1 (full set)
  js/admin.js        progressive enhancement (presets, confirm, avatar preview, sliders, drag reorder,
                     icon-type toggle, icon upload, short-link check, section nav, OG-card generation)
  js/auth.js         passkey sign-in and enrollment (WebAuthn); loaded on /login and /admin
  js/theme.js        visitor theme switcher (loaded synchronously in <head> when enabled)
  js/qr.js           QR modal enhancement (focus handling and Escape)
  icons/*.svg        bundled Simple Icons (white fill)
  fonts/             Inter + Font Awesome woff2
  default-avatar.svg, favicon.png
tests/               node:test suite (helpers in helpers.ts)
docs/                this library + API.md, DEPLOYMENT.md, THIRD-PARTY.md, PLAN.md
  diagrams/          generated Excalidraw diagrams + src/ generators + vendored tools (see diagrams/README.md)
SECURITY.md          threat model and controls (repo root — GitHub only detects it there)
```

## Request lifecycle

`createApp(deps)` returns a Hono app. Middleware runs in registration order:

1. **Security headers** on `*` — CSP, `X-Content-Type-Options`, `X-Frame-Options`,
   `Referrer-Policy`, `Permissions-Policy`, HSTS when secure cookies are on, and
   `Cache-Control: no-store` on `/login`, `/login/*`, `/admin`, `/admin/*`, and
   `/logout`.
2. **`authGuard`** on `/admin` and `/admin/*` — redirects to `/login` before any
   body is read.
3. **Route handlers** — public pages, discovery files, OpenPGP/WKD, auth, admin,
   backup.
4. **Active short links** — `GET /<slug>` redirects to the owning link's URL
   (`302`, `no-store`); the route sits immediately before the root-file handler
   so real routes always win.
5. **Site-verification files** — `GET /:file` serves an allow-listed `.html`,
   `.htm`, `.xml`, or `.txt` from `DATA_DIR/root/`.
6. **Static assets** — `/assets/uploads/*` (from `DATA_DIR`) first, then
   `/assets/*` (from `public/`).

`src/server.ts` is a thin bootstrap: it wires the pieces and calls
`@hono/node-server`'s `serve`. Everything testable lives in `createApp` so tests
can boot an app against a throwaway database.

## Data model

Six tables (`src/db.ts`):

| Table | Shape | Notes |
|---|---|---|
| `profile` | single row, `id = 1` | name, tagline, description, avatar_path |
| `links` | one row per link | ordered by `position`; colours, an optional "more info" description, and an optional unique short-link slug per link |
| `settings` | key/value | **all theme state** under `theme.*` keys |
| `auth` | single row, `id = 1` | password hash + salt, session secret, TOTP secret/enabled/last-step, `must_change` |
| `passkeys` | one row per passkey | credential id, public key JWK, algorithm, counter, label, timestamps |
| `used_challenges` | transient | consumed WebAuthn challenges (single-use) with expiry |

**Theme state is a key/value bag**, e.g. `theme.backgroundDark`,
`theme.defaultMode`, `theme.backgroundImageDark.imagePath`,
`theme.backgroundImageDark.opacity`, `theme.ogImagePath`. This is why new theme
settings need no migration (see
[invariants.md](invariants.md#9-theme-settings-use-the-keyvalue-table--no-migration)).

**Identity state uses the same bag** under `entity.*` keys (`entity.jobTitle`,
`entity.worksFor`, `entity.alumniOf`, `entity.knowsAbout`, `entity.email`, …).
These are the optional facts the admin **Identity** section publishes as
structured data; storing them in `settings` means adding a field needs no
migration either.

**Link options** live in the same bag under `links.showHoverInfo` and
`links.openInNewWindow` (both default to true). They gate the hover-card markup
and the `target="_blank"` attribute on every public link; the admin **Links**
section edits them with two checkboxes.

**OpenPGP state** is stored the same way under `pgp.publicKey` (the ASCII-armored
public key, empty when unset). `src/pgp.ts` validates it and derives the Web Key
Directory lookups from the key's User ID emails; `app.ts` serves `/pgp.asc` and
the `/.well-known/openpgpkey` endpoints.

**Seeding.** `ensureSeeded` applies `DEFAULT_SEED` (the "Alex Rivera" demo) only
when no profile row exists. It is idempotent — later edits, including deleting
every link, survive restarts.

## Rendering

`src/render.ts` owns all HTML generation as template literals. It has no database
access — it receives plain objects and returns strings. Every interpolated value
passes through `escapeHtml`; every CSS value through `sanitizeCss`.

- **`renderProfilePage`** — the public page: profile, links (each can render a
  hover/focus "more info" card whose `Open:` footer shows the link's short link
  when one is active; both the card and `target="_blank"` follow the global
  `linkSettings`), discovery meta
  (`canonical`, `theme-color`, schema.org `Person` JSON-LD, `rel="me"`,
  `rel="alternate"` including the OpenPGP key when set), a per-request `<style>`
  block for the theme, the avatar-triggered QR modal (an inline SVG built by
  `qr.ts`), and the visitor switcher when enabled.
- **`renderLoginPage`** — the password form (sets the CSRF cookie) and, when a
  passkey is enrolled, the **Sign in with passkey** button (password form hidden
  when a passkey is the only factor). **`renderTotpPage`** — the second step
  after a password when TOTP is enabled.
- **`renderAdminPage`** — the editor: nav, profile, identity, openpgp, theme,
  avatar, preview, favicon, background, links, backup/restore, security (password,
  TOTP setup/disable, passkey list/add/remove).
- **Discovery files** — `renderRobotsTxt`, `renderSitemap`, `renderLlmsTxt`, and
  `src/contact.ts` for `contact.vcf` / `contact.json` / WebFinger. When an
  OpenPGP key is set they also point at `/pgp.asc`, and `src/pgp.ts` drives the
  `/pgp.asc` and `/.well-known/openpgpkey` routes.

## Authentication and sessions

- `ensureAuth` (in `auth.ts`, called at boot): a fresh install without
  `ADMIN_PASSWORD` generates a random one-time bootstrap password, prints it once
  to the logs, and sets `auth.must_change = 1`. If `ADMIN_PASSWORD` is set it
  wins and re-hashes when it changes — a legacy override, not the normal flow.
  An existing install still on the retired `changeme` hash is moved into the
  forced-change flow on boot. Changing the password rotates the session secret,
  invalidating sessions; signing out with a valid session rotates it too.
- The first visit to `/admin` while `must_change` is set is redirected to
  `/admin/set-password`, which forces a secure password before anything else can
  be edited.
- The admin can change the password from the **Security** section
  (`POST /admin/password`): it verifies the current password, requires 8+
  characters, rotates the session secret (signing out every other session), and
  re-issues the current session so the user stays logged in. When
  `ADMIN_PASSWORD` is set, the UI notes that the environment value wins on
  restart.
- Forgot the password? `node src/reset-password.ts [new-password]` resets it
  (generates and prints a password if omitted; an explicit argument is not
  echoed) and rotates the session secret; in the container:
  `docker exec -it profile-page node src/reset-password.ts`.
- **Second factors** are optional and managed in the Security section. **TOTP**
  (`src/totp.ts`) is enabled after confirming a code from the QR/manual key;
  the password step then sets a signed 5-minute pending cookie and redirects to
  `/login/totp`, and the last accepted time step is stored so codes cannot be
  replayed. **Passkeys** (`src/webauthn.ts`) are discoverable WebAuthn
  credentials with user verification; `/login` offers passwordless sign-in when
  any passkey is enrolled (a passkey is a complete factor and does not also ask
  for TOTP), and password-only login is refused once a factor exists. WebAuthn challenge/pending cookies are short-lived HMAC tokens signed
  with the session secret; each challenge is also consumed once server-side
  (`used_challenges`). Enrolling/removing a factor requires the current password.
  Adding/removing/disabling any factor rotates the session secret, signing out
  other sessions. Lost factors are recovered with
  the CLI (`reset-mfa.ts` / `reset-password.ts`). Examples: `totpCode`,
  `verifyTotp`, `verifyRegistration`, `verifyAssertion`.
- Sessions are **stateless** HMAC-SHA256 tokens (`<expiry-ms>.<hmac>`), 7-day TTL,
  in an `HttpOnly`, `SameSite=Lax`, `Secure` (in production) cookie.
- Every state-changing POST uses a **double-submit CSRF cookie**.
- Login is **rate-limited** (5 / 15 min per client IP; the IP is the last valid
  IP `X-Forwarded-For` entry), with the attempt reserved before password
  verification; shared across the password and second-factor steps.
- **Backups and seeds contain content only** — never the password, session
  secret, TOTP secret, or passkeys.

Full threat model: [SECURITY.md](../../SECURITY.md).

## Uploads

`saveImage(bytes, dir, maxBytes)`:
1. `detectImageType` checks **magic bytes** (JPEG/PNG/WebP only).
2. Size cap (5 MB default; 8 MB for backgrounds).
3. Writes a **random 16-byte hex filename** — the client filename is never used.

`deleteUpload` removes a file only when it lives under `/assets/uploads/` with a
plain basename, so bundled assets are never touched.

The **social preview image** (`theme.ogImagePath`, the 1200×630 card emitted as
`og:image`/`twitter:image`) is generated in the browser: `admin.js` renders the
profile card on a `<canvas>` and uploads the PNG through the same
`saveImage`/`deleteUpload` pipeline (invariant 12 — no server-side codec).

## Backup and restore

`GET /admin/backup` streams a `.tar.gz` (`seed.json` + every file in `uploads/`)
built by the dependency-free `src/tar.ts`. `POST /admin/restore` parses it in
full, validates everything, then writes. Caps, traversal/symlink rejection, and
upload type/extension validation (SVG rejected) are documented in
[API.md](../API.md#backup-archive-format).

## Theme and background composition

Each theme slot (dark/light) has a base (`backgroundDark`/`backgroundLight`, a
CSS colour or gradient) and a `BackgroundSettings` object. `backgroundValue()`
composes the final CSS `background`:

- No image → the solid `color` if set, else the base.
- Image, full opacity → `url(...) <placement>, <behind>`.
- Image, `opacity < 100` → a translucent **veil** of `color` is drawn over the
  image: `linear-gradient(rgba(r,g,b,1-opacity), …), url(...), color`.

CSS cannot set the opacity of a `background-image`, so the veil is how a faded
image over a solid colour is achieved. See
[decisions.md](decisions.md#adr-010-background-image-opacity-via-a-colour-veil).

## Diagrams

Documentation pictures are **generated**, never hand-edited in a browser
(ADR-021). Each lives in `docs/diagrams/<name>.excalidraw`, generated from
`docs/diagrams/src/<name>.mjs`, with a rendered `docs/diagrams/<name>.svg`
committed beside it (GitHub markdown cannot show `.excalidraw`). Tooling is
vendored in `docs/diagrams/tools/`. `signals.excalidraw` (the README's
signals-to-audiences map) uses hand-placed geometry, an **elbowed bus** instead
of straight fan arrows, Helvetica titles + Cascadia code notes, and generic
wording — its locked options and regeneration/validation commands are in
[../diagrams/README.md](../diagrams/README.md).

**Change a diagram** — edit the generator, regenerate the `.excalidraw`, run
`validate.mjs` and `@excalidraw/cli check` (must be **0 issues**), render the
`.svg`, look at the rendered picture, and re-read any README alt text that
describes it.

## Extension points

**Add a route** — register it in `src/app.ts`. Put any rendering in `render.ts`,
any data access in `db.ts`, any validation in `validate.ts`. If it is a plain
top-level `GET` path, also add it to `RESERVED_SHORTLINKS` so a link short link
cannot shadow it (invariant 16).

**Add a theme setting** — add it to `ThemeSettings` (`types.ts`) and a default in
`defaults.ts`; read/write it in `getTheme`/`saveTheme`; expose it in the admin
form; add it to `normalizeTheme` in `seed-file.ts`. No migration needed.

**Add an admin section** — add a `<section id="…" class="admin-card">` in
`renderAdminPage`, a matching nav link, and (if it saves) a route. Reuse the
existing card / field / subsection / button classes (see
[ui-guidelines.md](ui-guidelines.md)).

**Add client behaviour** — an external file in `public/js/`, loaded from
`render.ts`. No inline scripts (invariant 8).

## Layering rules

| Layer | File(s) | Must not |
|---|---|---|
| HTTP / routing | `app.ts` | build HTML strings or SQL |
| Rendering | `render.ts` | touch the database or the request |
| Data access | `db.ts` | know about HTTP or HTML |
| Validation | `validate.ts` | depend on anything else in `src/` |
| Domain types | `types.ts` | contain logic |
| Styling | `public/css/*` | require JS to lay out |

Keeping these seams clean is what makes the app testable without a server.
