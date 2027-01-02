# API and data model

The app is server-rendered; there is no general-purpose JSON API (a few
admin/agent endpoints return JSON). This document describes the HTTP routes, the
SQLite schema, and the seed-file format.

## Routes

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/` | public | Rendered profile page (includes canonical, `theme-color`, schema.org `Person` JSON-LD, and the avatar QR-share modal) |
| `GET` | `/health` | public | `200 ok` |
| `GET` | `/<slug>` | public | Active short link: `302` to the link's URL (`Cache-Control: no-store`); `404` when no link owns the slug |
| `GET` | `/<file>` | public | Site-verification file (`.html`/`.htm`/`.xml`/`.txt`) from `DATA_DIR/root/`; `404` otherwise |
| `GET` | `/robots.txt` | public | `text/plain`; allows the page, disallows `/admin` and `/login`, points at the sitemap |
| `GET` | `/sitemap.xml` | public | `application/xml`; single-URL sitemap (with `lastmod`) for the canonical page |
| `GET` | `/llms.txt` | public | `text/plain`; profile summary, identity facts, and links for LLM/agent crawlers |
| `GET` | `/contact.vcf` | public | vCard 4.0 download (`text/vcard`, `Content-Disposition: attachment`) |
| `GET` | `/contact.json` | public | JSON profile summary for agents (`Access-Control-Allow-Origin: *`) |
| `GET` | `/.well-known/webfinger` | public | WebFinger JRD (RFC 7033) for `acct:me@<host>` / `acct:<slug>@<host>` / the base URL |
| `GET` | `/pgp.asc` | public | ASCII-armored OpenPGP public key (`application/pgp-keys`); `404` when none is set |
| `GET` | `/.well-known/openpgpkey/hu/<hash>` | public | Web Key Directory direct-method lookup; returns the binary key (`application/octet-stream`), supports `HEAD`, `404` on no match |
| `GET` | `/.well-known/openpgpkey/policy` | public | Web Key Directory policy file (zero length); `404` when no key is set |
| `GET` | `/.well-known/openpgpkey/<domain>/hu/<hash>` | public | WKD advanced-method lookup (matched against the email domain) |
| `GET` | `/.well-known/openpgpkey/<domain>/policy` | public | WKD advanced-method policy file |
| `GET` | `/login` | public | Login form (sets the CSRF cookie); includes the passkey button when a passkey is enrolled |
| `POST` | `/login` | public | Verify password. With TOTP enabled, sets a signed 5-minute pending cookie and `302 /login/totp`; when only passkeys are enrolled, password-only is refused (`401`); otherwise sets the session cookie and `302 /admin` |
| `GET` | `/login/totp` | pending cookie | TOTP second-step form; redirects to `/login` without a valid pending cookie |
| `POST` | `/login/totp` | pending cookie + CSRF | Verify the 6-digit TOTP code (replay-protected); clears the pending cookie, sets the session cookie; `302 /admin` |
| `POST` | `/login/passkey/options` | public + CSRF | WebAuthn assertion options (JSON) for discoverable passkey sign-in; sets a signed 5-minute challenge cookie |
| `POST` | `/login/passkey/verify` | public + CSRF + challenge cookie | Consume the single-use challenge and verify the passkey assertion (origin, RP ID, UV, signature, counter); sets the session cookie; returns `{"ok":true,"redirect":"/admin"}` |
| `POST` | `/logout` | public + CSRF | Clears the session cookie and, when a valid session was present, rotates the session secret; `302 /login` |
| `GET` | `/admin` | session | Admin editor |
| `GET` | `/admin/set-password` | session | Forced first-password form; only while the bootstrap password must be changed, otherwise `302 /admin` |
| `POST` | `/admin/set-password` | session + CSRF | Set the first password (new + confirm; min 8 chars) while the bootstrap password must be changed. Rotates the session secret and re-issues the current session. |
| `GET` | `/admin/shortlink/check` | session | Live short-link availability check (`slug`, optional `id`); returns JSON |
| `POST` | `/admin/profile` | session + CSRF | Save the profile (name, tagline, description) |
| `POST` | `/admin/identity` | session + CSRF | Save the identity facts (alternate name, job title, works for, alumni of, knows about, public email/phone) |
| `POST` | `/admin/pgp` | session + CSRF | Save an ASCII-armored OpenPGP **public** key (empty clears it). Rejects private keys, malformed armor, non-public-key blocks, and keys without an email User ID. |
| `POST` | `/admin/theme` | session + CSRF | Save the default theme mode, visitor toggle, and text colours (preserves favicon/background settings) |
| `POST` | `/admin/avatar` | session + CSRF | Upload an avatar (multipart, max 6 MB body) |
| `POST` | `/admin/ogimage` | session + CSRF | Upload the social preview image (multipart, max 6 MB body) |
| `POST` | `/admin/ogimage/remove` | session + CSRF | Remove the preview image; `og:image` falls back to the avatar |
| `POST` | `/admin/icon` | session + CSRF | Upload a link icon; returns `{"path": "/assets/uploads/..."}` as JSON so the admin JS can fill the icon path field. The previous icon is not deleted (links may share one). |
| `POST` | `/admin/favicon` | session + CSRF | Upload a favicon (multipart, max 6 MB body) |
| `POST` | `/admin/favicon/remove` | session + CSRF | Reset the favicon to the bundled default |
| `POST` | `/admin/background` | session + CSRF | Upload a background image for `theme=dark\|light` (multipart, max 9 MB body) |
| `POST` | `/admin/background/remove` | session + CSRF | Remove the background image for `theme=dark\|light` |
| `POST` | `/admin/background/options` | session + CSRF | Set size/position/repeat/attachment, opacity, and colour for `theme=dark\|light` |
| `POST` | `/admin/links` | session + CSRF | Create a link, or update when `id` is present |
| `POST` | `/admin/links/options` | session + CSRF | Save the global link options (`showHoverInfo`, `openInNewWindow`; absent checkbox = off) |
| `POST` | `/admin/links/:id/delete` | session + CSRF | Delete a link |
| `POST` | `/admin/links/reorder` | session + CSRF | Persist order from a comma-separated `order` field |
| `POST` | `/admin/password` | session + CSRF | Change the admin password (current + new + confirm; min 8 chars). Rotates the session secret, signing out other sessions, and re-issues the current session. Rate-limited (10 / 15 min per client IP). |
| `POST` | `/admin/totp/begin` | session + CSRF | Verify current password, then generate and store a pending TOTP secret (shown as QR + manual key on `/admin`); `302 /admin?ok=1#security` |
| `POST` | `/admin/totp/enable` | session + CSRF | Confirm a valid code for the pending secret (code attempts rate-limited); enables TOTP and rotates the session secret; `302 /admin?ok=1#security` |
| `POST` | `/admin/totp/cancel` | session + CSRF | Discard a pending (not enabled) TOTP secret |
| `POST` | `/admin/totp/disable` | session + CSRF | Disable TOTP (requires current password); clears the secret and rotates the session secret |
| `POST` | `/admin/passkeys/options` | session + CSRF | Verify current password, then return WebAuthn registration options (JSON) with existing credentials excluded; sets a signed 5-minute challenge cookie |
| `POST` | `/admin/passkeys` | session + CSRF + challenge cookie | Consume the single-use challenge, verify and store a passkey (`label`, `clientDataJSON`, `attestationObject`; the credential ID comes from attested authData); rotates the session secret; returns `{"ok":true,"redirect":"/admin?ok=1#security"}` |
| `POST` | `/admin/passkeys/:id/delete` | session + CSRF | Remove a passkey (requires current password) and rotate the session secret |
| `GET` | `/admin/backup` | session | Download a `.tar.gz` of the profile, theme, identity, link options, OpenPGP key, links, and uploads |
| `POST` | `/admin/restore` | session + CSRF | Validate and apply an uploaded `.tar.gz` backup |
| `GET` | `/assets/*` | public | Bundled assets from `public/` |
| `GET` | `/assets/uploads/*` | public | Uploaded files from `DATA_DIR/uploads/` |

Unauthenticated requests to `/admin*` receive `302 /login`. While
`auth.must_change` is set, authenticated `/admin*` requests other than
`/admin/set-password` and `/admin/password` redirect to `/admin/set-password`.
Admin POSTs without a valid CSRF token receive `403`. Invalid input redirects
back to `/admin?error=...`.

Every state-changing POST is size-capped before its body is read: text forms at
64 KB, `/admin/pgp` at 512 KB, `/login` at 16 KB, image uploads at 6 MB,
backgrounds at 9 MB, and backup restore at 51 MB. An over-limit request receives
`413 Payload Too Large`.

## Short links

A link may carry one optional `shortlink` slug. While set, `GET /<slug>` responds
`302` with `Cache-Control: no-store` to the link's URL. Slugs are 1–32 characters
of lowercase letters, digits, and inner hyphens (input is trimmed and lowercased),
must be unique across links, and may not be `admin`, `login`, `logout`, `health`,
`assets`, or `pgp` so they never shadow an app route. A 302 rather than a 301 is
deliberate: the owner can change the target or clear the slug.

There is no separate short-link table or admin section. The slug lives on the
link row, so editing or clearing it — or deleting the link — frees it
immediately. `GET /admin/shortlink/check?slug=...` (add `&id=...` while editing)
returns `{"slug":"...","available":true}` or
`{"slug":"...","available":false,"error":"..."}`; the save route validates again.
While active, the public button and the hover card's `Open:` footer show and
open the short link instead of the real target.

## Contact and discovery endpoints

All are derived from the profile at request time — no personal data is stored in
the repository.

- **`/contact.vcf`** — a vCard 4.0 (`FN`, `N`, `TITLE`, `NOTE`, `PHOTO`, the
  profile URL followed by one `URL` per link, an optional `KEY`
  (`application/pgp-keys`) when an OpenPGP key is set, `UID`, `REV`; plus `ROLE`,
  `ORG`, `EMAIL`, and `TEL` when the matching identity fields are set). Values
  are escaped, control characters stripped from URLs, and lines folded per RFC
  6350. `REV` is the profile's `updated_at`, so the document is stable between
  edits. The homepage links it with `<link rel="alternate" type="text/vcard">`
  and a visible "Add to contacts" link.
- **`/contact.json`** — `{ name, tagline, description, url, avatar, vcard,
  pgpKey?, sameAs[], links[], …identity }`. Each `links[]` entry is
  `{ text, url }` plus an optional plain-text `description` when the link has
  "more info" text: the Markdown source, never rendered HTML.
- **Site-verification files** — a `.html`, `.htm`, `.xml`, or `.txt` file placed
  in `DATA_DIR/root/` is served at the site root (e.g. `/google….html`), for
  Google/Bing/Yandex ownership checks. The directory sits under the gitignored
  `DATA_DIR`, so the tokens are never committed. Any other root path is `404`.
- **Profile-page structured data** — a schema.org `ProfilePage` wrapping a
  `Person` (`@id`, `givenName`/`familyName`, and any configured `jobTitle`,
  `worksFor`, `alumniOf`, `knowsAbout`, `email`, `telephone`, `alternateName`,
  plus `sameAs`), a microformats `h-card`, and Open Graph `profile` meta. The
  identity fields are set in the admin **Identity** section.
- **`/.well-known/webfinger`** — answers `resource=acct:me@<host>`,
  `acct:<name-slug>@<host>`, or the base URL; anything else is `404`, and a
  missing `resource` is `400` (RFC 7033 §4.2). The JRD's `subject` echoes the
  requested resource and it advertises the profile page, avatar, vCard, JSON, the
  OpenPGP key (`application/pgp-keys`, when set), and each link as `rel="me"`.
- The homepage also sends `Link: </contact.vcf>; rel="alternate"; type="text/vcard",
  </contact.json>; rel="alternate"; type="application/json"` and one
  `<link rel="me">` per link. `/sitemap.xml` carries a `lastmod`, and `/llms.txt`
  carries a `Facts` block plus the machine endpoints.
- **OpenPGP key and Web Key Directory** — an optional ASCII-armored public key
  is edited in the admin **OpenPGP** section and published at `/pgp.asc`. When
  set, `/contact.json` gains `pgpKey`, `/contact.vcf` gains a `KEY` property,
  `/llms.txt`, `/.well-known/webfinger`, the homepage `<link rel="alternate"
  type="application/pgp-keys">` and the homepage `Link` header point at it.
  Following
  [draft-koch-openpgp-webkey-service](https://www.ietf.org/archive/id/draft-koch-openpgp-webkey-service-19.html),
  `/.well-known/openpgpkey/hu/<hash>` (direct) and
  `/.well-known/openpgpkey/<domain>/hu/<hash>` (advanced) return the **binary**
  key when the hash matches an email User ID on the key (and, for the advanced
  path, its domain); `HEAD` is supported and the policy files are served (empty).
  The hashed local-part is `zbase32(SHA-1(ascii-lower(local-part)))`. The
  mail-based update protocol (`submission-address`) is not implemented — keys
  are managed in the admin panel. The policy file is `404` until a key is set.

## Database schema

SQLite, opened with WAL mode and foreign keys on. Created on first run.

### `profile` (single row, `id = 1`)

| Column | Type | Notes |
|---|---|---|
| `name` | TEXT | Display name |
| `tagline` | TEXT | Short line under the name |
| `description` | TEXT | Bio paragraph |
| `avatar_path` | TEXT NULL | `/assets/uploads/...`, or NULL for the bundled default |
| `updated_at` | TEXT | `datetime('now')` |

### `links`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `position` | INTEGER | Display order, ascending |
| `text` | TEXT | Button label |
| `url` | TEXT | `http(s)` only |
| `description` | TEXT | Optional "more info" (max 2000 chars); a small markdown subset, shown in the public-page hover card |
| `shortlink` | TEXT NULL | Optional lowercase slug; NULL when inactive. Unique across links (partial unique index). |
| `icon_type` | TEXT | `fa` or `image` |
| `icon_value` | TEXT | Font Awesome class, or an image path |
| `icon_color` | TEXT NULL | NULL inherits the text colour |
| `text_color` | TEXT | Hex |
| `color_mode` | TEXT | `solid` or `gradient` |
| `color_from` | TEXT | Hex |
| `color_to` | TEXT | Hex (used when `gradient`) |
| `border_color` | TEXT NULL | NULL means no border |
| `created_at` / `updated_at` | TEXT | `datetime('now')` |

`description` was introduced after the first release. On startup `openDatabase`
checks `PRAGMA table_info(links)` and runs
`ALTER TABLE links ADD COLUMN description TEXT NOT NULL DEFAULT ''` only when
the column is missing, so an existing database keeps every link with an empty
description. See [ADR-015](governance/decisions.md#adr-015-safe-markdown-subset-for-link-descriptions-and-a-css-hover-card).

`shortlink` uses the same additive migration (adding a nullable `TEXT` column)
and then creates a partial unique index (`WHERE shortlink IS NOT NULL`), so an
older database keeps every link without a short link and two links can never
claim the same slug. See
[ADR-016](governance/decisions.md#adr-016-short-links-live-on-the-link-row).

The older per-link `new_window` column and per-link `newWindow` seed field are
retired: opening links in a new tab is now the global `links.openInNewWindow`
setting. Existing databases may still carry the column; it is ignored, and older
seeds/backups that include `newWindow` remain readable.

### `settings` (key/value)

Theme values are stored under `theme.*` keys: `backgroundDark`, `backgroundLight`,
`textDark`, `textLight`, `accentColor`, `faviconPath`, `ogImagePath`,
`defaultMode`, `visitorToggle`, and, per colour scheme,
`theme.backgroundImageDark.*` / `theme.backgroundImageLight.*` with the sub-keys
`imagePath`, `size`, `position`, `repeat`, `attachment`, `color`, and `opacity`.

Identity facts use the same table under `entity.*` keys: `alternateName`,
`jobTitle`, `worksFor`, `alumniOf`, `knowsAbout`, `email`, and `telephone`
(`alumniOf` and `knowsAbout` are newline-separated).

The OpenPGP public key lives under `pgp.publicKey` (ASCII-armored, empty string
when unset).

Global link options live under `links.showHoverInfo` and
`links.openInNewWindow` (`"true"`/`"false"`; both default to `true` when unset).
`showHoverInfo` controls whether the public page renders the per-link hover card;
`openInNewWindow` controls `target="_blank"` on every public link. Adding these
needs no schema migration — `settings` is a key/value table. See
[ADR-023](governance/decisions.md#adr-023-global-link-options-in-settings).

### `auth` (single row, `id = 1`)

| Column | Type | Notes |
|---|---|---|
| `password_hash` | TEXT | scrypt output, hex |
| `password_salt` | TEXT | Random hex |
| `session_secret` | TEXT | HMAC key for session and short-lived ceremony tokens |
| `totp_secret` | TEXT | Base32 TOTP secret; empty when none/unset (a pending or active secret) |
| `totp_enabled` | INTEGER | 0/1; enabled only after a valid code is confirmed |
| `totp_last_step` | INTEGER | Last accepted TOTP time step for replay rejection (-1 when none) |
| `must_change` | INTEGER | 0/1; forces a password change at `/admin/set-password` |
| `updated_at` | TEXT | |

The `totp_*` and `must_change` columns are additive: `openDatabase` checks
`PRAGMA table_info(auth)` and adds any missing column with a default, so older
databases upgrade in place.

### `passkeys`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `credential_id` | TEXT UNIQUE | Base64url WebAuthn credential ID |
| `public_key` | TEXT | Credential public key as a JSON JWK |
| `algorithm` | TEXT | `ES256`, `RS256`, or `EdDSA` |
| `counter` | INTEGER | Last accepted signature counter (0 for synced passkeys) |
| `label` | TEXT | Owner-chosen name (max 64 chars) |
| `created_at` | TEXT | `datetime('now')` |
| `last_used_at` | TEXT NULL | Updated on successful sign-in |

### `used_challenges`

| Column | Type | Notes |
|---|---|---|
| `challenge` | TEXT PK | Consumed WebAuthn challenge value |
| `expires_at` | INTEGER | Epoch milliseconds; expired rows are pruned on each verify |

Both `passkeys` and `used_challenges` are created with `CREATE TABLE IF NOT
EXISTS` on boot. Neither the `auth` row, `passkeys`, nor `used_challenges` is
included in the content backup/seed — second-factor credentials never leave the
database through the admin UI.

## Theme value format

`backgroundDark` / `backgroundLight` are the base CSS `background` layer (a colour
or gradient) shown beneath any background image. They are passed through
`sanitizeCss`, which strips everything outside `[a-zA-Z0-9#(),.%\s/-]` and keeps
only local `/assets/` `url(...)` references (rejecting `..`).

Each colour scheme also has a `BackgroundSettings` object:

| Field | Values | Default |
|---|---|---|
| `imagePath` | `/assets/uploads/...` or `null` | `null` |
| `size` | `cover`, `contain`, `stretch`, `auto` | `cover` |
| `position` | `center`, `top`, `bottom`, `left`, `right`, `top left`, `top right`, `bottom left`, `bottom right` | `center` |
| `repeat` | `no-repeat`, `repeat` | `no-repeat` |
| `attachment` | `scroll`, `fixed` | `scroll` |
| `color` | hex (`#rrggbb`) or `null` | `null` |
| `opacity` | `0`–`100` | `100` |

`color` is the solid colour behind the image, and is also used as the page
background when there is no image (`null` falls back to `backgroundDark` /
`backgroundLight`). `opacity` fades the image toward that colour: because CSS
cannot set the opacity of a `background-image`, the renderer draws a translucent
veil of `color` over the image instead. With an image, no colour, or full
opacity, the value stays a plain shorthand:

```
url(/assets/uploads/bg.webp) bottom right/contain repeat fixed, radial-gradient(circle, #151826 28%, #0d0f18 100%)
```

At 40% opacity over `#112233`, it becomes:

```
linear-gradient(rgba(17, 34, 51, 0.6), rgba(17, 34, 51, 0.6)), url(/assets/uploads/bg.webp) center/cover no-repeat scroll, #112233
```

Every option is an enum or a validated hex colour, so no user-supplied string
reaches the stylesheet except the validated asset path. `background-attachment:
fixed` is unreliable on iOS Safari; `scroll` is the safe default.

### Theme mode and visitor selection

| Field | Values | Default | Meaning |
|---|---|---|---|
| `defaultMode` | `light`, `dark`, `system` | `system` | The scheme shown when a visitor has not chosen one. `system` follows `prefers-color-scheme`. |
| `visitorToggle` | boolean | `false` | When true, the public page renders a bottom-right switcher and honours a visitor's saved choice. |

A forced `light`/`dark` default is baked into the `<html data-theme="...">`
attribute, so it applies without JavaScript. When `visitorToggle` is on, the
page also loads `/assets/js/theme.js` (synchronously, before paint) which applies
the visitor's `localStorage` choice and wires the switcher. The switcher offers
light, dark, and system; choosing system clears the stored override.

## Seed file

On first run, `ensureSeeded` applies the built-in demo profile from
`src/defaults.ts` (`DEFAULT_SEED`) when the database has no profile row. It is
idempotent and never overwrites existing content.

`node src/seed.ts <file.json>` replaces the profile, theme, identity, OpenPGP
key, and all links. See `personal-seed.example.json` for the shape:

```json
{
  "profile": { "name": "...", "tagline": "...", "description": "...", "avatarPath": "/assets/uploads/avatar.jpg" },
  "theme": {
    "backgroundDark": "...", "backgroundLight": "...",
    "textDark": "#ffffff", "textLight": "#222222",
    "accentColor": "#0085ff", "faviconPath": "/assets/favicon.png",
    "ogImagePath": "/assets/uploads/preview.png",
    "backgroundImageDark": {
      "imagePath": "/assets/uploads/bg-dark.webp",
      "size": "cover", "position": "center",
      "repeat": "no-repeat", "attachment": "scroll",
      "color": "#112233", "opacity": 60
    },
    "backgroundImageLight": {
      "imagePath": null, "size": "cover", "position": "center",
      "repeat": "no-repeat", "attachment": "scroll",
      "color": null, "opacity": 100
    },
    "defaultMode": "system",
    "visitorToggle": false
  },
  "entity": {
    "alternateName": "Zaph", "jobTitle": "Cloud Architect", "worksFor": "Example Inc",
    "alumniOf": ["TU Delft"], "knowsAbout": ["Cloud", "Platform engineering"],
    "email": "me@example.com", "telephone": "+31 6 1234"
  },
  "pgpKey": "-----BEGIN PGP PUBLIC KEY BLOCK-----\n...\n-----END PGP PUBLIC KEY BLOCK-----\n",
  "linkSettings": { "showHoverInfo": true, "openInNewWindow": true },
  "links": [
    {
      "text": "Example", "url": "https://example.com",
      "description": "**Now shipping** — a short note shown in the hover card.",
      "shortlink": "example",
      "iconType": "fa", "iconValue": "fa-solid fa-link", "iconColor": null,
      "textColor": "#ffffff", "colorMode": "solid",
      "colorFrom": "#0085ff", "colorTo": "#0085ff", "borderColor": null
    }
  ]
}
```

Image paths in a seed file refer to files under `DATA_DIR/uploads/`; the JSON and
the uploads must travel together. `backgroundImageDark` / `backgroundImageLight`,
`ogImagePath`, `defaultMode`, `visitorToggle`, a link's `description` and
`shortlink`, the whole `entity` object, `linkSettings`, and `pgpKey` are
optional: older seed files without them are filled in with the defaults above
(`entity` defaults to every field empty, `linkSettings` to both options on, a
missing link description to an empty string, a missing short link to `null`, and
a missing `pgpKey` to empty). A non-string link `description`, `shortlink`, or
`pgpKey`, and a non-boolean option in `linkSettings`, is rejected, and the description is
normalised (CRLF to LF, control characters dropped) and capped at 2000
characters. A short link is trimmed/lowercased, and the seed is rejected if it
is malformed, reserved, or duplicated across links. A non-empty `pgpKey` must be
a valid ASCII-armored OpenPGP public key (validated the same way as the admin
form).

## Backup archive format

`GET /admin/backup` returns a gzip-compressed tar (`.tar.gz`) containing:

```
seed.json          # the current profile, theme, identity, linkSettings, pgpKey, and links
uploads/<file>     # every file in DATA_DIR/uploads/
```

The archive contains content only — the password, session secret, TOTP secret,
and passkeys are **not** included, so restoring a backup can never add or remove
a second factor.

`POST /admin/restore` accepts the same layout. Validation, in order:

1. Size caps: 50 MB compressed, 48 MB decompressed, 2000 entries, 1 MB seed,
   and 16 MB per upload.
2. Valid gzip, then a valid tar. Entry names must be relative, with no `..` or
   backslashes; symlinks and device nodes are rejected.
3. A `seed.json` at the archive root (or, for hand-made archives, a single
   root-level `*.json` file). The seed is parsed and validated with the same URL,
   asset-path, and OpenPGP-key rules as the admin routes.
4. Every `uploads/*` entry must have a plain, dot-free basename and be a JPEG,
   PNG, or WebP by magic bytes, and the filename's extension must match the
   detected type. SVG and disguised files are rejected.
5. macOS AppleDouble (`._*`) and `.DS_Store` entries are ignored.

Nothing is written until all entries pass. New files are written first, then any
file not present in the archive is removed, so a failure never leaves the uploads
directory empty.
