# Decisions

Architecture Decision Records. Each captures a choice that is now **locked** —
the rationale is here so it is not silently relitigated. To change one, open an
issue and supersede the record; do not quietly diverge.

Format: Context → Decision → Consequences.

---

## ADR-001: Two runtime dependencies, standard library first

**Context.** The app must be easy to audit, patch, and self-host. Every
dependency is permanent, externally-maintained code.

**Decision.** Ship exactly `hono` and `@hono/node-server` at runtime. Reach for
the Node standard library (`node:sqlite`, `node:crypto`, `node:fs`, `node:zlib`)
first. Dev-only tooling is fine; runtime dependencies are not.

**Consequences.** A trivial supply-chain surface and a tiny image. Occasionally we
write more code ourselves (the tar reader, the rate limiter) than a library would
require — that is the accepted trade.

---

## ADR-002: No build step

**Context.** TypeScript normally needs a compile or bundle step.

**Decision.** Run `.ts` directly with Node's built-in type stripping (Node ≥ 24).
`npm start` is `node src/server.ts`; the container runs the same files.

**Consequences.** The edit→run loop is instant and the deployed artifact is the
source. In exchange, only *erasable* TypeScript syntax is allowed
(`erasableSyntaxOnly`), and there is no transpile-time optimisation.

---

## ADR-003: `node:sqlite` with a key/value `settings` table

**Context.** The app needs persistence, and it grows new theme settings over time.
`CREATE TABLE IF NOT EXISTS` cannot add columns to an existing database.

**Decision.** Use the built-in `node:sqlite` (WAL mode). Store **all theme state**
in a `settings` key/value table under `theme.*` keys. Only `profile`, `links`,
`auth`, `passkeys`, and `used_challenges` are typed tables.

**Consequences.** Adding a theme setting needs no migration. Changing a *column*
on `profile`/`links` is a breaking change requiring a documented reset path. No
ORM, no query builder — parameterised SQL by hand.

> Additive columns are handled since ADR-015: an idempotent `ALTER TABLE` in
> `migrateSchema` adds a missing column with a default, so no reset is needed for
> that case. Destructive/type-changing columns still need the reset path above.

---

## ADR-004: Server-rendered HTML, no frontend framework

**Context.** A link-in-bio page is mostly static content with a small editor.

**Decision.** Render HTML with template literals on the server. Ship one
hand-written CSS file per surface (plus the bundled Font Awesome stylesheet) and a
little progressive-enhancement JS. No React/Vue/Svelte, no hydration, no SPA
router.

**Consequences.** Fast first paint, works without JS, trivial to host. Rich
interactions (drag reorder, live previews) are written by hand.

---

## ADR-005: shadcn/ui reimplemented as hand-written CSS

**Context.** The admin should feel like a modern, familiar UI without pulling in
Tailwind + a component framework (violates ADR-001/002).

**Decision.** Reimplement shadcn/ui's *design language* — the dark token palette,
card/field/button shapes, focus rings — as plain CSS in `public/css/admin.css`.

**Consequences.** A consistent, good-looking admin with zero build tooling. New
components must be written by hand following
[ui-guidelines.md](ui-guidelines.md), not installed.

---

## ADR-006: Client-side image processing

**Context.** Favicons must be square PNGs and backgrounds should be downscaled
WebP; both need an image codec.

**Decision.** Do it in the browser with `<canvas>` (`public/js/admin.js`). The
server only magic-byte-validates and size-caps uploads.

**Consequences.** No server-side codec dependency, keeping the dependency budget
at two. No-JS uploads are stored as-is (still validated and capped) — an accepted
degradation.

---

## ADR-007: Stateless HMAC sessions and scrypt

**Context.** A single admin account needs login without a session store.

**Decision.** `scrypt` password hashing (`node:crypto`) with a per-install salt;
stateless HMAC-SHA256 session tokens in an `HttpOnly`, `SameSite=Lax`, `Secure`
cookie; double-submit CSRF on every state-changing POST; IP rate limiting on
login.

**Consequences.** No session table, no server-side session state. Changing the
password rotates the session secret, invalidating old sessions; signing out with
a valid session rotates it too. Request-path verification uses async scrypt, the
login limiter reserves an attempt before hashing and is bounded in memory
(ADR-022). Accepted limits (scrypt defaults, no lockout) are recorded in
[SECURITY.md](../../SECURITY.md).

---

## ADR-008: Dependency-free tar for backup/restore

**Context.** Backup/restore needs a `.tar.gz` archive.

**Decision.** Write a minimal ustar reader/writer (`src/tar.ts`) instead of adding
a tar library.

**Consequences.** Zero dependencies and full control over validation (rejecting
absolute paths, traversal, symlinks, device nodes). We own the format edge cases
and test them (`tests/tar.test.ts`).

---

## ADR-009: Rebase merges for a linear history

**Context.** Feature branches can be merged as merge commits, squash, or rebase.

**Decision.** Merge feature/fix PRs with a **rebase merge**, so each commit lands
on `main` in order with no merge node. Dependabot PRs stay squash-merged.

**Consequences.** A clean, linear, bisectable history. A rebase merge rewrites the
commits onto `main`, so the feature branch's original commits become orphaned —
delete the branch after merging.

---

## ADR-010: Background image opacity via a colour veil

**Context.** The theme supports a background image with an opacity and a solid
colour behind it. CSS has no way to set the opacity of a `background-image`.

**Decision.** Draw a translucent **veil** of the solid colour over the image:
`linear-gradient(rgba(r,g,b,1-opacity), rgba(r,g,b,1-opacity)), url(image) …, color`.
The colour also becomes the page background when there is no image.

**Consequences.** True "image over colour at N% opacity" using only CSS, with no
extra element or JS. The colour is the blend target, so opacity is only meaningful
alongside a colour (the admin enables the swatch with the colour checkbox).

---

## ADR-011: Visitor theme selection — server-baked default, pre-paint script

**Context.** The owner can force light/dark/system and optionally let visitors
switch. A JS-applied theme risks a flash of the wrong theme.

**Decision.** Bake a forced default into `<html data-theme="…">` so it applies
**without JS**. When visitor selection is enabled, load a tiny external
`theme.js` **synchronously in `<head>`** (before paint) that applies the visitor's
`localStorage` choice and wires the switcher. No inline scripts (CSP invariant).

**Consequences.** No flash of the wrong theme, a correct no-JS default, and a
strict `script-src 'self'`. The switcher is a progressive enhancement.

---

## ADR-012: The public page is a from-scratch reimplementation

**Context.** The page replaces a LinkStack install and reproduces its look
faithfully.

**Decision.** Reimplement the look in `public/css/style.css` from scratch. Copy
no LinkStack code; the verified-badge SVG is the one permitted asset (MIT).

**Consequences.** Clear licensing and a stylesheet we fully understand. Fidelity
is verified against the source page (see [PLAN.md](../PLAN.md)); small intentional
deltas are documented there.

---

## ADR-013: QR code from a hand-written encoder; the modal is CSS-only

**Context.** The public page offers a QR code for its own URL, opened by clicking
the avatar. Encoding a QR code needs GF(256) Reed-Solomon error correction,
symbol placement, and mask selection — normally a library. The project allows
exactly two runtime dependencies and prefers hand-written, understood code.

**Decision.** Implement the QR Code model-2 encoder in `src/qr.ts` (byte mode,
error-correction level M, versions 1–40) instead of adding a dependency — the
same call as the hand-written `src/tar.ts` (ADR-008). It returns a module matrix;
`render.ts` draws it as inline SVG, black on white so it scans in either theme.
The modal is pure CSS (`:target`), so it works with JavaScript disabled; a small
`public/js/qr.js` adds focus handling and Escape as progressive enhancement.

**Consequences.** No third-party code, so invariants 1 and 15 hold. The encoder
is unit-tested against Project Nayuki's reference (MIT): three full module
matrices plus a checksum sweep covering versions 1–40, all matching exactly —
including the automatic mask choice, which follows the standard penalty rules. A
new client file and a new source file are added to the source map in
[architecture.md](architecture.md).

---

## ADR-014: Identity facts live in `settings`, published as structured data

**Context.** Search engines and AI agents describe a person best when the page
states the entity unambiguously (name parts, role, employer, expertise, links).
Those facts are optional and owner-specific, so they must be editable, not
hard-coded.

**Decision.** Add an optional **Identity** set (alternate name, job title, works
for, alumni of, knows about, public email/phone) stored under `entity.*` keys in
the existing key/value `settings` table — no schema migration (the same reason as
ADR-003). `render.ts` publishes them as a schema.org `ProfilePage` wrapping a
`Person` (with a stable `@id`), a microformats `h-card`, and Open Graph `profile`
meta; `contact.ts` adds them to the vCard (`ROLE`/`ORG`/`EMAIL`/`TEL`) and
`contact.json` (`sameAs` + facts); `llms.txt` gains a `Facts` block and the
sitemap a `lastmod`. The seed/backup format gains an `entity` object (normalised
to empty for older backups).

**Consequences.** Adding another identity field needs no migration — a key, a
form field, and a place in the structured output. Values are escaped like every
other output; the public email/phone are opt-in and clearly labelled as public.
On-page markup alone does not create authority — external corroboration
(reciprocal `rel="me"`/backlinks from authoritative profiles) still does — but the
page now presents a machine-unambiguous anchor.

---

## ADR-015: Safe markdown subset for link descriptions and a CSS hover card

**Context.** A link button holds one short label, but people often want to say
more about a link without turning the page into an article. Rendering owner-typed
markdown is a classic XSS foot-gun: a renderer that emits links, images, or raw
HTML hands an attacker the page. Adding a markdown library would also break the
two-dependency budget (ADR-001).

**Decision.** Store one optional `description` per link and render it with a
hand-written, dependency-free subset (`src/markdown.ts`): paragraphs, line
breaks, `**bold**`, `*italic*`/`_italic_`, `---`/`***` rules, `-`/`*` and `1.`
lists, and inline code. There are **no** links, images, headings, code fences, or
raw HTML, and the renderer never emits an attribute or a URL. All input is
HTML-escaped *before* any formatting tag is added, so only fixed tags can appear
in the output. Length is capped at 2000 characters upstream, and the patterns
are bounded to avoid pathological backtracking.

The description is persisted in a new `links.description` column. Because
`CREATE TABLE IF NOT EXISTS` cannot alter an existing table (ADR-003), startup
runs an idempotent `PRAGMA table_info(links)` check and adds the column only
when it is missing — an additive migration, not a breaking reset.

On the public page each link is wrapped in a positioned `.link-hover-item` holding the
existing anchor and a **sibling** card (never a nested anchor) with the icon at
double size, the title, the rendered description, and a footer with plain
`Open:` text followed by a real anchor for the URL (without its scheme) that
reuses the link's URL, target, and rel attributes. The card is an absolute overlay revealed by `:hover` /
`:focus-within` inside `@media (hover: hover)` only, so touch devices never get
a stuck card and tapping still navigates. To keep the card reachable it appears
after a 0.6 s hover delay, lingers 0.8 s after the pointer leaves, and a
transparent bridge spans the gap between the button and the card. The hovered
row raises its `z-index`, so the card is never painted under the next button. It
uses the page's `--fg` variables plus a slightly translucent, blurred surface
that follows the theme (like the QR modal), so no new tokens are needed; the
overlay causes no layout shift, and `height`/`width` caps keep long descriptions
and small viewports usable.

**Consequences.** Descriptions look formatted without any new dependency, and
the escape-then-format order means no user text can reach an HTML attribute or
URL context. The subset is intentionally narrower than CommonMark (no nested
emphasis, no links); unsupported syntax shows as literal text, which is the safe
failure mode. `contact.json` carries the description as plain text and
`llms.txt` collapses it to one line. Existing databases migrate automatically
and existing links read back with an empty description.

---

## ADR-016: Short links live on the link row

**Context.** The owner wants memorable, shareable URLs for links whose real
targets are cryptic (Matrix and Signal are the motivating examples). A separate
short-link registry would need its own maintenance screen and could leave stale
entries behind; this is a deliberately small, single-user app with no
unattended cleanup jobs.

**Decision.** Store one optional `shortlink` slug on each link
(`links.shortlink`, nullable). A partial unique index
(`WHERE shortlink IS NOT NULL`) enforces uniqueness without making "no short
link" a duplicate. `GET /<slug>` responds `302` with `Cache-Control: no-store`
to the link's URL, and the route sits immediately before the root-file handler
so real routes always win. Slugs are 1–32 lowercase letters, digits, and inner
hyphens; they are normalised (trimmed/lowercased), must be unique across links,
and may not shadow app routes (`admin`, `login`, `logout`, `health`, `assets`, `pgp`).
The editor checks availability on blur through
`GET /admin/shortlink/check` and the save route validates again as the
authoritative gate. There is no separate table, admin section, or short-link
lifecycle: a slug exists only while it is set on a link, so editing, clearing,
or deleting that link frees it immediately. While active, the button and the
public hover card's `Open:` footer show and open the short link instead of the
target.

**Consequences.** Short links cannot outlive their link, which removes the need
for a maintenance screen. A 302 rather than a 301 is deliberate: both the target
and the slug are editable, and a cached permanent redirect would keep pointing
at an old target. Because slugs occupy the site root, the reserved list must be
kept in sync if a new plain top-level route is added. Existing databases gain
the nullable column through the same idempotent additive migration as ADR-015,
and seed/backup validation rejects malformed, reserved, and duplicate slugs so a
restore cannot introduce an invalid short link.

---

## ADR-017: Touch access to link details via an asterisk trigger and bottom sheet

**Status: Superseded by [ADR-018](#adr-018-touch-devices-keep-plain-tap-to-open).**

**Context.** ADR-015's link details card is revealed by hover or keyboard focus
and is deliberately hidden on touch devices, where the button keeps navigating.
That leaves touch users unable to read a link's description. Long-press — the
obvious analogue — conflicts with the OS link preview/context menu on iOS and
Android, is undiscoverable, and is hard to make accessible. A first tap that only
reveals details also breaks the expected tap-to-open behaviour of a link.

**Decision.** Render a small asterisk (`*`) trigger in each link's top-right
corner, shown only under
`@media (hover: none)`. The trigger is a sibling of the button (never nested
inside the anchor), so tapping the link still navigates. It links to
`#link-more-<id>`; CSS `:target` turns the existing details card into a fixed
bottom sheet with a backdrop, close link, and a full-width **Open** action. The
backdrop and close links clear the fragment; no JavaScript is required to open
or close the sheet. `public/js/link-more.js` only adds focus restoration and
Escape, mirroring `qr.js`. Desktop hover/focus behaviour is unchanged.

**Consequences.** Touch users get the description and short-link action without
losing tap-to-open, and the interaction is discoverable through a visible
control. The sheet reuses the card markup, so there is one source of truth for
the description and destination. The cost is a touch-only per-link affordance
and a separate public script (loaded only when links exist). If a future change
adds another card action, both the hover footer and the sheet's full-width
action must be kept in sync.

**Superseded.** On a real phone the small marker still looked cluttered, so the
touch trigger and sheet were removed in ADR-018.

---

## ADR-018: Touch devices keep plain tap-to-open

**Context.** ADR-017 added a touch-only asterisk trigger and bottom sheet so
phone visitors could read link descriptions. On a real phone the marker still
looked cluttered, and the extra sheet, backdrop, markup, and script were not
worth the visual and maintenance cost.

**Decision.** Remove the touch trigger, bottom sheet, backdrop, close and
full-width actions, and `public/js/link-more.js`. The link details card remains
desktop-only (`@media (hover: hover)`), with the existing delayed show/linger
behaviour. Touch visitors tap the link directly; its destination is the active
short link when one is set, otherwise the real URL.

**Consequences.** The public page becomes simpler: no touch-only affordance,
markup, styles, or script, and mobile returns to the original single
tap-to-open interaction. Mobile visitors no longer see link descriptions, which
is accepted. ADR-017 is superseded, and ADR-015's original touch behaviour is
restored.

---

## ADR-019: OpenPGP public key and Web Key Directory

**Context.** The owner wants their OpenPGP public key at a fixed URL
(`/pgp.asc`) and discoverable by mail clients through the Web Key Directory
(draft-koch-openpgp-webkey-service). The app is single-user and has no mail
service, so the mail-based submission and confirmation protocol cannot run here.

**Decision.** Store one ASCII-armored public key in the `settings` bag under
`pgp.publicKey`, edited in an **OpenPGP** admin card. Saving validates the
armor (CRC24) and packet stream, rejects private key material, and extracts
email User IDs; `/pgp.asc` serves the armored key. WKD covers the key's User ID
emails: `/.well-known/openpgpkey/hu/<hash>` (direct) and
`/.well-known/openpgpkey/<domain>/hu/<hash>` (advanced) return the binary key
when the hash matches (and, for the advanced path, the domain), with `HEAD`
support and the required empty policy file. `submission-address` and the
update protocol are deliberately not implemented. When set, the discovery
surfaces point at `/pgp.asc` (`contact.json`, the vCard `KEY`, `llms.txt`,
WebFinger, the homepage `<link rel="alternate">` and the `Link` header), and no
visible front-page button is added.

**Consequences.** Key material is owner-managed in the admin panel and travels
with backup and seed (`pgpKey`). WKD hashes use
`zbase32(SHA-1(ascii-lower(local-part)))` and the key is served unmodified; the
spec's per-address User ID stripping is not performed because this is a
single-owner key. No runtime dependency or schema migration is added.

---

## ADR-020: Second factors — hand-written TOTP and WebAuthn passkeys

**Context.** A single password protects `/admin`. The owner wants optional
multi-factor login — an authenticator-app OTP and, where available, passkeys —
without adding runtime dependencies (ADR-001) or a build step (ADR-002).

**Decision.** Keep both factors optional, independently manageable from the
admin Security section, and entirely in-house on `node:crypto`:

- **TOTP** (`src/totp.ts`): RFC 6238 SHA-1 / 6 digits / 30 s with ±1 step drift
  and last-accepted-step replay rejection. Secret and replay state are additive
  columns on `auth`; QR reuses the existing dependency-free encoder.
- **Passkeys** (`src/webauthn.ts`): a minimal WebAuthn verifier — bounded CBOR
  decoder, COSE→JWK for ES256/RS256/EdDSA, registration with attestation
  conveyance `none` (statement not validated), passwordless assertion with user
  verification. Credentials live in a new `passkeys` table. A small external
  script (`public/js/auth.js`) drives `navigator.credentials`; challenge and
  pending-login state are short-lived HMAC cookies.
- **Login policy**: TOTP is a second step after the password; a passkey is a
  discoverable passwordless sign-in alternative and a complete factor (it does
  not additionally require TOTP when both are enrolled). Once any factor is
  enrolled, password-only login is refused. Enrolling or removing a factor requires the
  current password, WebAuthn challenges are single-use server-side, and
  adding/removing/disabling a factor rotates the session secret. Credentials are
  excluded from content backups/seeds. Lockout recovery is CLI-only
  (`reset-mfa.ts` / `reset-password.ts`).

**Consequences.** No dependency, no migration reset (additive columns + new
table), and the login surface stays tiny. The hand-written crypto surface
(CBOR/COSE/WebAuthn, TOTP) must be reviewed carefully and covered by tests; the
TOTP secret lives unencrypted in the local database, attestation provenance is
not validated, passkeys are bound to the configured domain and require JS, and
there are no recovery codes.

---

## ADR-021: Diagrams are generated Excalidraw files in `docs/diagrams/`

**Context.** The README needs one picture that explains what the profile page
emits to each audience (human visitors, link unfurlers, search crawlers, LLMs/AI
agents, contact apps, mail/PGP clients). The picture must be reproducible,
diffable, and safe to change later without a design tool — and it must not leak
personal content, because the repository is public.

**Decision.** Keep diagrams as **generated plain-JSON `.excalidraw` files** in
`docs/diagrams/`, beside their generator in `docs/diagrams/src/` and a rendered
`.svg` for GitHub markdown; the tooling is vendored once in
`docs/diagrams/tools/` from the `excalidraw-diagrams` skill. For `signals.mjs`
the layout is hand-placed with the vendored low-level helpers (the declarative
`*.diagram.json` builder cannot do a 6-wide fan or mixed fonts), and the
design options are locked in [../diagrams/README.md](../diagrams/README.md):

- **landscape**, emitter above, six destinations in a horizontal row;
- **elbowed bus** connectors (`elbowed: true`, `roundness: {type: 2}`,
  `fixedPoint: [0.5, 1]` → `[0.5, 0]`, `gap: 4`) — a shared trunk/bus/drop, not
  straight fan arrows;
- **Helvetica** (normal) for titles, **Cascadia** (code) for technical details;
- `PALETTE.blue` emitter + connectors, `PALETTE.green` audience boxes;
- **generic wording only** — no domain or owner name in a repo artefact.

Every element carries `customData.excalidrawGenerators` naming its source, so a
generated file must never be edited in the browser. The gate is
`validate.mjs` (0 errors) → `@excalidraw/cli check` (**0 issues**) →
`render` → the rendered picture reviewed visually.

**Consequences.** A diagram change is a generator edit, re-run, validate,
re-render, and a README re-check of the alt text — no new runtime dependency, no
build step. The README embeds `signals.svg` under **Features**. The vendored
skill tools are copies (re-sync after a skill update); the `.excalidraw` JSON
is committed so the picture stays editable in the Excalidraw app.

---

## ADR-022: Security hardening after the public-exposure audit

**Context.** The app is a publicly exposed single-user page behind a reverse
proxy. An audit found headers trusted from the request (forwarded-host
poisoning), a first-run well-known bootstrap password, a login rate-limit race
with blocking `scryptSync`, backup/restore accepting archive-controlled
extensions and SVG, a token signature length mismatch, unbounded CBOR tag
recursion, and thin CI supply-chain controls.

**Decision.** Require `BASE_URL` when `NODE_ENV=production` (the app refuses to
start without it); never trust `X-Forwarded-Host`; use the last valid IP
`X-Forwarded-For` entry. Generate a random one-time bootstrap password printed
once to the logs and gate `/admin` on `auth.must_change`; detect a legacy
`changeme` install on boot and reject it as `ADMIN_PASSWORD`. Use async
`crypto.scrypt` on request paths, reserve login and password-check attempts
before verification, and bound the limiter map. Backup restore requires a plain basename whose
extension matches the magic-byte type, rejects SVG, and caps the archive at
48 MB decompressed / 2000 entries / 1 MB seed / 16 MB per upload. Compare token
signatures by byte length, depth-limit CBOR tags, allow-list local `/assets/`
`url()` in `sanitizeCss`, set `no-store` on auth/admin routes, and rotate the
session secret on logout for a valid session. CI adds `npm audit`, SHA-pins
actions, digest-pins the base image with `--ignore-scripts`; `main` is
branch-protected and CodeQL default scanning is enabled.

**Consequences.** Production deployments must set `BASE_URL` (documented in
`.env.example` and DEPLOYMENT). Concurrent login attempts cannot bypass the limit
or stall the event loop. Backups made before ADR-022 that contain SVG uploads are
no longer restorable (the app never generated SVG uploads itself). The container
memory limit is 256 MB to leave headroom for scrypt threads and restore.

---

## ADR-023: Global link options in `settings`

**Context.** Link hover cards (ADR-015) always rendered and each link carried its
own `newWindow` checkbox. Neither is right for every visitor or layout: hover
cards can look cluttered on some pages, and owners wanted one switch for whether
links open in a new tab.

**Decision.** Add two page-wide options stored in the `settings` key/value table
under `links.showHoverInfo` and `links.openInNewWindow` (both default to `true`
and need no schema migration). They are edited by checkboxes at the top of the
admin **Links** section (`POST /admin/links/options`) and are included in backup
and seed files as `linkSettings`; older seeds missing it default to both on.
When `showHoverInfo` is off, `renderLink` omits the `.link-hover-item` wrapper
and `.link-hover-card` markup entirely. When `openInNewWindow` is off,
`target="_blank"` is omitted from both the button and the card's `Open:` link.
The per-link "Open in new window" checkbox is removed and the legacy
`links.new_window` column is ignored (kept on older databases, no destructive
migration); the global setting overrides all links.

**Consequences.** One switch controls every link, with no per-link dead state in
the admin UI. Existing installs keep hover cards and new-tab links by default.
Backups and seeds round-trip the options; seeds carrying the retired `newWindow`
field still parse, their value ignored.
