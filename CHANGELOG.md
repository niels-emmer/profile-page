# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Global link options**: the admin **Links** section now starts with two
  checkboxes — **Show extra info on hover** and **Open links in a new window**
  (both on by default). Turning hover off omits the public hover-card markup;
  turning new-window off removes `target="_blank"` from every link. This replaces
  the per-link "Open in new window" checkbox; the global setting applies to all
  links. Stored as `links.showHoverInfo` / `links.openInNewWindow` in `settings`
  and included in backups and seeds as `linkSettings`.

### Security

- **Random bootstrap password**: a fresh install without `ADMIN_PASSWORD` now
  generates a random one-time password (printed once to the logs) instead of
  starting on the well-known `changeme` password; `auth.must_change` forces a
  change at `/admin/set-password`. An existing install still on `changeme` is
  moved into the forced-change flow on the next boot.
- **Forwarded-host poisoning fixed**: `X-Forwarded-Host` is no longer trusted;
  `BASE_URL` is now required when `NODE_ENV=production` (the app refuses to
  start without it). In development, unset falls back to the `Host` header plus
  `X-Forwarded-Proto`. `X-Forwarded-For` entries must be valid IPs.
- **Login DoS/rate-limit race fixed**: password checks now use async
  `crypto.scrypt` and reserve the rate-limit attempt before hashing (login and
  authenticated current-password routes), so concurrent requests cannot bypass
  the limit or block the event loop. The limiter map is bounded and evicts
  expired/oldest keys.
- **Backup restore hardened**: upload filenames must be safe basenames whose
  extension matches the magic-byte type; SVG and disguised files are rejected.
  Caps lowered (48 MB decompressed, 2000 entries enforced during tar parsing,
  1 MB seed, 16 MB per upload); the container memory limit is raised to 256 MB.
- **Token/cookie robustness**: session and expiring-token signatures compare
  byte lengths before `timingSafeEqual` (a crafted multibyte cookie returns
  false instead of a 500). WebAuthn CBOR tag nesting is depth-limited.
- **Hardening**: `isSafeAssetRef` uses a strict `/assets/` allow-list;
  `sanitizeCss` allow-lists only local `/assets/` `url()`; logout rotates the
  session secret when a valid session is present (unauthorised visitors cannot
  sign the admin out); `/login/*` and `/admin/*` responses are
  `Cache-Control: no-store`; `reset-password.ts` no longer echoes a supplied
  password and rejects the retired default.
- **CI / supply chain**: CI now runs `npm audit --omit=dev --audit-level=high`
  and pins actions to commit SHAs; the Docker base image is digest-pinned and
  `npm ci` runs with `--ignore-scripts`; `main` is branch-protected (PR +
  required CI check) and CodeQL default code scanning is enabled.

### Fixed

- **Admin Security section spacing**: the TOTP and Passkeys subsections and the
  add-passkey fields now use the standard 1rem vertical rhythm (previously the
  TOTP box, passkey fields, and **Add passkey** button touched the elements
  above them).

## [1.2.0] — 2026-12-25

### Added

- **Two-factor authentication (TOTP)**: from the admin **Security** section,
  enrol an authenticator app (QR code or manual key, confirmed with a code).
  Standard RFC 6238 (SHA-1, 6 digits, 30-second step, ±1 step drift, replay
  rejection). Login becomes password → 6-digit code; disabling requires the
  current password. Hand-written on `node:crypto` (no new dependency).
- **Passkeys (WebAuthn)**: enrol multiple named passkeys (Touch ID, Windows
  Hello, security keys) from **Security** and sign in from `/login` without a
  password. Discoverable credentials with user verification; ES256/RS256/EdDSA;
  challenge/origin/RP ID/signature/counter checks; hand-written CBOR/COSE
  verification on `node:crypto` (no new dependency). Passkeys are bound to the
  configured domain (`BASE_URL`) and need HTTPS or `localhost`.
- **Password-only login refused once a factor exists**, and every factor change
  (enrol, remove, disable) requires the current password, rotates the session
  secret (signing out other sessions), and consumes WebAuthn challenges
  single-use server-side. Second factors are stored in the database only and
  never included in backups or seeds.
- **Second-factor recovery**: new `node src/reset-mfa.ts` clears TOTP and
  passkeys while keeping the password; `node src/reset-password.ts` also clears
  both factors. Both rotate the session secret.
- **OpenPGP public key**: paste an ASCII-armored public key in the admin
  **OpenPGP** section and it is published at `/pgp.asc` (`application/pgp-keys`).
  Private keys, malformed armor, and non-public-key blocks are rejected. The key
  is included in backups and the seed file (`pgpKey`).
- **Web Key Directory**: `/.well-known/openpgpkey/hu/<hash>` (direct) and
  `/.well-known/openpgpkey/<domain>/hu/<hash>` (advanced) serve the binary key
  for email User IDs on the key per
  draft-koch-openpgp-webkey-service, with `HEAD` support and an empty policy
  file. The mail-based update protocol is not implemented.
- **Key discovery**: when a key is set, `/contact.json`, `/contact.vcf`
  (`KEY`), `/llms.txt`, `/.well-known/webfinger`, the homepage `<link
  rel="alternate" type="application/pgp-keys">`, and the homepage `Link` header
  point at `/pgp.asc`. The public page has no new visible UI.

### Removed

- **Touch link-details sheet**: removed the mobile asterisk trigger, bottom
  sheet, backdrop, and `link-more.js`. Touch devices keep plain tap-to-open;
  the link button opens the short link when set, otherwise the real target.
  The desktop hover card is unchanged.

## [1.1.0] — 2026-11-08

### Added

- **Link "more info" descriptions**: every link has an optional description,
  edited in a textarea in the link editor and stored with the link. Existing
  databases gain the column automatically on startup (an idempotent `ALTER
  TABLE` guarded by `PRAGMA table_info`), so old links simply read back with an
  empty description.
- **Safe Markdown rendering**: descriptions support a small, dependency-free
  subset — paragraphs, line breaks, **bold**, *italic*, `---` rules, bullet and
  numbered lists, and inline code. There are no links, images, headings, or raw
  HTML; all text is escaped before formatting, so hostile input renders as inert
  literal text.
- **Front-page hover cards**: on hover-capable devices each link reveals a card
  with its icon at double size, title, rendered description, and a footer where
  plain `Open:` text is followed by the URL as a link (shown without its scheme,
  dashed underline that turns solid on hover) that opens the same URL.
  The card appears after a short delay, lingers a little longer after the pointer
  leaves, and uses a slightly translucent surface; it is keyboard-reachable via
  focus, causes no layout shift, and is skipped on touch devices so taps keep
  navigating normally. The description also appears in `contact.json` and
  `llms.txt`.
- **Touch link details**: on touch devices, a small **\*** button in each
  link's top-right corner opens its details card as a bottom sheet with a
  full-width **Open** action. Tapping the link itself still opens it; the
  desktop hover card is unchanged. The sheet reuses the QR modal's CSS
  `:target` pattern (works without JavaScript) with a small script for focus
  handling and Escape.
- **Short links**: every link can carry an optional slug (for example
  `your-domain.com/matrix`) that redirects to its real target. The field lives
  in the link editor, normalises to lowercase, and is checked on blur and again
  on save; duplicates and reserved paths (`admin`, `login`, and the app's other
  root routes) are rejected. The slug is stored on the link row, so editing or
  clearing it frees the old value immediately and deleting the link frees it
  too. While active, the button and the public hover card's **Open:** footer
  show and open the short link instead of the target. Existing databases gain
  the column automatically via the same idempotent additive migration used for
  descriptions.
- **Identity & discoverability fields**: an admin **Identity** section adds
  optional facts — alternate name, job title, works for, alumni of, knows about,
  and public email/phone — published as schema.org structured data, a
  microformats `h-card`, Open Graph `profile` meta, the vCard
  (`ROLE`/`ORG`/`EMAIL`/`TEL`), `contact.json`, and a `Facts` block in
  `llms.txt`. The page's JSON-LD is now a `ProfilePage` wrapping a `Person` with
  a stable `@id` and `givenName`/`familyName`, and the sitemap carries a
  `lastmod`. The fields are stored in the key/value `settings` table, so no
  migration is needed, and they round-trip through seed/backup.
- **QR code share modal**: clicking the avatar opens a modal with a QR code for
  the page URL, the URL shown as text (without its scheme), and a "Get your own
  profile page" link to the project. The QR is generated server-side by a
  dependency-free encoder (`src/qr.ts`) and drawn as inline SVG; the modal works
  without JavaScript (CSS `:target`), with a small script adding focus handling
  and Escape.
- **Link icon upload**: in the link editor, choosing **Image path** shows an
  **Upload icon** button that resizes/converts the graphic in the browser,
  uploads it, and fills the icon path field. Choosing **Font Awesome** shows a
  lookup link and the icon colour field. Only the fields for the selected icon
  type are shown.
- **Admin Preview image section**: a **Generate** button renders a 1200×630
  social preview card (avatar, name, and tagline on the accent colour) in the
  browser and uploads it; the public page emits it as `og:image` /
  `twitter:image`, falling back to the avatar when unset. A plain file upload is
  the no-JS fallback.
- **Admin Security section**: change the admin password from the UI (min 8
  characters). The session secret is rotated, signing out every other session,
  and the current session is re-issued. Rate-limited per client IP.
- **Admin Theme section**: choose a default of light, dark, or system, and
  optionally let visitors switch the theme themselves.
- **Visitor theme switcher**: a non-intrusive icon in the bottom-right corner of
  the public page that expands on hover (or tap on mobile) to offer light, dark,
  and system. The choice is remembered in `localStorage`. A forced default
  applies without JavaScript.
- **Per-theme background image opacity and a solid background colour** behind it
  (both for the dark and light scheme), so a faded image can sit over a colour.
  The colour also becomes the page background when there is no image.
- **Site-verification files**: drop a Google/Bing/Yandex ownership file into
  `DATA_DIR/root/` and it is served at the site root (e.g.
  `/googledbb15ec766251fa6.html`). The directory is under the gitignored
  `DATA_DIR`, so the tokens stay out of the repository.
- **Bootstrap password flow**: a fresh install starts with the password
  `changeme` and the first visit to `/admin` forces you to pick a secure one
  (`/admin/set-password`). `ADMIN_PASSWORD` is no longer part of the default
  setup — the password is managed from the UI.
- **Password reset script** (`src/reset-password.ts`): reset a forgotten admin
  password from the container (`docker exec -it profile-page node
  src/reset-password.ts`), then restart. Also signs out every session.
- A **governance library** under `docs/governance/` — invariants, architecture,
  style guide, UI guidelines, testing, workflow, and locked decisions (ADRs) —
  linked from a new root [`AGENTS.md`](AGENTS.md), so anyone can fork and develop
  in a consistent style.

### Changed

- **Short-link buttons**: the public link button now uses the active short link
  as its destination, matching the hover-card footer. The real URL remains the
  fallback when no slug is set.
- The reverse-proxy Docker network is now configurable via `PROXY_NETWORK` in
  `.env` (default `proxy-net`) instead of being hardcoded in
  `docker-compose.yml` — the quick start no longer assumes a network named
  `proxy-net`.
- `Cache-Control: no-cache` on `/assets/*` so browsers revalidate JS/CSS after
  a deploy instead of serving a stale `admin.js` (which made new buttons
  silently do nothing).
- The preview-image **Generate** button now shows "Generating…" while it works
  and can never hang on font loading.
- README: added an "Editing your profile" section documenting the admin panel,
  how to sign in, and how to find Font Awesome icon classes for links.

### Fixed

- Admin **Preview image** Generate button: the deployed `admin.js` could be
  served from the browser cache after an upgrade, so the button appeared to do
  nothing. Cache revalidation + visible feedback fix this.
- Admin colour pickers no longer stretch to the full field width; they render as
  compact swatches inline with their label.
- Added spacing between the background upload and options forms in the admin
  panel.
- Split the admin "Backup & restore" card into clearly labelled **Backup** and
  **Restore** sub-sections, each with its own description and controls.
- Reorganised the admin **Background** section to match the rest of the panel: an
  inline upload/remove row, a responsive grid for the placement selects, and an
  opacity slider — instead of full-width stacked controls.

### Security

- Every state-changing POST is now size-capped before its body is read (64 KB
  for text forms, 16 KB for login, 6 MB for images, 9 MB for backgrounds, 51 MB
  for restore), closing an unbounded-buffering path on the text routes.
- Theme text colours are validated with `isHexColor` like the accent colour,
  instead of accepting arbitrary strings.
- Replacing a link icon no longer deletes the previous upload, because two links
  may share one icon.
- The password-reset script rejects empty or short passwords.
- The login rate limiter drops empty keys so its event map cannot grow
  unboundedly.
- `Cache-Control: no-store` on `/admin*` and `/login`, which embed the CSRF
  token.

## [1.0.0] — 2026-09-29

First stable release: a minimal, self-hosted, single-user link-in-bio page.

### Added

- Public profile page at `/` with name, tagline, description, avatar, and link
  buttons.
- Admin editor at `/admin` (password login) with CSRF protection and login rate
  limiting.
- Custom favicon upload/remove — centre-cropped to a 512×512 PNG in the browser,
  with an `apple-touch-icon`.
- Per-theme background images (dark and light) with size, position, repeat, and
  scroll options; uploads are resized and converted to WebP in the browser.
- Drag-to-reorder links (Pointer Events), with Move up/down buttons as the
  no-JS/keyboard fallback.
- One-click backup and restore as a `.tar.gz` (profile, theme, links, and
  uploads).
- Colour presets and solid/gradient buttons with an automatically readable text
  colour.
- Dark and light themes that follow the visitor's OS preference.
- Crawler/agent files: `robots.txt`, `sitemap.xml`, `llms.txt`, a canonical link,
  `theme-color`, and schema.org `Person` JSON-LD.
- Contact exchange: `/contact.vcf` (vCard 4.0), `/contact.json`, and
  `/.well-known/webfinger` (RFC 7033).
- Seed-file support (`node src/seed.ts <file.json>`) and a representative demo
  profile seeded on first run.

### Security

- scrypt password hashing, HMAC-signed HttpOnly `SameSite=Lax` session cookies,
  CSRF double-submit tokens, and a 5/15-minute login rate limiter.
- Strict security headers (CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`).
- Upload validation by magic bytes with generated filenames; SVG sanitisation on
  restore.
- Hardened container: non-root, read-only root filesystem, `cap_drop: ALL`,
  `no-new-privileges`, and no published ports.
- Control characters rejected in URLs and asset paths, vCard URIs sanitised, and
  forwarded hosts validated.

### Documentation

- README, `docs/API.md`, `docs/DEPLOYMENT.md`, `SECURITY.md`,
  `docs/THIRD-PARTY.md`, `CONTRIBUTING.md`, and `CODE_OF_CONDUCT.md`.

[Unreleased]: https://github.com/niels-emmer/profile-page/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/niels-emmer/profile-page/releases/tag/v1.2.0
[1.1.0]: https://github.com/niels-emmer/profile-page/releases/tag/v1.1.0
[1.0.0]: https://github.com/niels-emmer/profile-page/releases/tag/v1.0.0
