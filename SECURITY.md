# Security

`profile-page` is a single-user, self-hosted app. The public page is meant to be
world-readable; everything under `/admin` is private. This document describes the
threat model, the controls in place, and the risks that are knowingly accepted.

## Threat model

| Asset | Exposure | Protection |
|---|---|---|
| Public profile content, discovery files, OpenPGP key | Internet | None needed — public by design |
| Admin editor (`/admin`) | Internet | Password login + optional TOTP and/or passkeys + signed session cookie |
| SQLite database + uploads | Local disk only | Gitignored, never served except `/assets/uploads/*` |
| Admin password / session secret | Environment / database | Never committed; `.env` gitignored |

The app assumes it runs behind a TLS-terminating reverse proxy on a private
network, with no published ports. It does not implement TLS itself.

## Authentication

- **Password hashing** — `scrypt` via `node:crypto`, 64-byte derived key, a fresh
  16-byte random salt whenever the password is set. Verification uses
  `timingSafeEqual`.
- **Sessions** — stateless HMAC-SHA256 tokens (`<expiry-ms>.<hmac>`), 7-day TTL.
  The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when `SECURE_COOKIES` is
  on (default in production). Changing the password rotates the session secret,
  invalidating all existing sessions; signing out with a valid session also
  rotates it, so the old token cannot be replayed. Token signatures are compared
  as fixed-length byte buffers, so a crafted multibyte cookie is rejected rather
  than throwing.
- **Bootstrap password** — a fresh install without `ADMIN_PASSWORD` generates a
  random one-time password, prints it once to the logs, and sets a
  `must_change` flag that forces a new password at `/admin/set-password`. The
  former well-known `changeme` password is no longer used (and is rejected as
  `ADMIN_PASSWORD`); an existing install still on it is moved into the
  forced-change flow on the next boot.
- **Rate limiting** — 5 failed logins per 15 minutes per client IP. The client IP
  is taken from the **last valid IP** `X-Forwarded-For` entry, i.e. the address
  appended by the trusted proxy; earlier entries are client-controlled and
  ignored. The attempt is reserved before the password check, so concurrent
  requests cannot all slip past the limiter while the first one is hashing, and
  password hashing/verification runs asynchronously off the event loop. The
  in-memory limiter map is bounded and evicts expired/oldest keys.
- **CSRF** — double-submit cookie on every state-changing POST, including
  `/logout`. The token is a 32-byte random value in a non-`HttpOnly` cookie,
  echoed in a hidden form field and compared with `timingSafeEqual`.
  `SameSite=Lax` and `form-action 'self'` provide defence in depth.
- **Second factors** — both are optional, enabled from the admin **Security**
  section, and independent: the password alone is never sufficient once either
  is enrolled. A passkey is a complete principal factor: with both enrolled,
  passkey sign-in is passwordless and does not additionally require TOTP, while
  password sign-in requires the TOTP code.
  - **TOTP (authenticator app)** — RFC 6238, SHA-1, 6 digits, 30-second step,
    ±1 step clock-drift window, hand-written on `node:crypto` (`src/totp.ts`).
    Starting enrolment requires the current password; it generates a fresh
    160-bit secret, shows the `otpauth://` URI as a QR (reusing `src/qr.ts`)
    plus the manual key, and only enables after a valid code is confirmed (code
    confirmation is rate-limited). Login becomes password → signed 5-minute
    pending cookie → `/login/totp` code. The last accepted time step is stored,
    so a captured code cannot be replayed. Disabling requires the current
    password.
  - **Passkeys (WebAuthn)** — hand-written verifier (`src/webauthn.ts`) using
    only `node:crypto`: a bounded CBOR decoder, COSE→JWK for ES256/RS256/EdDSA,
    and signature verification. Registration requires the current password,
    user presence and user verification, a matching challenge/origin/RP ID
    hash, and a valid public key; attestation conveyance is `none` and the
    attestation statement is not validated. Login is passwordless with
    discoverable credentials (`/login/passkey/options` →
    `/login/passkey/verify`), requires user presence and user verification,
    checks the RP ID hash, origin, challenge, and signature, and rejects a
    non-zero sign counter that did not increase. Challenges are signed cookies
    bound to the ceremony kind with a 5-minute expiry, and are additionally
    consumed **once** server-side (a `used_challenges` row is written on the
    first verification attempt), so a captured assertion cannot be replayed even
    for synced passkeys that always report counter 0. Multiple named passkeys
    are allowed; adding and removing one require the current password.
  - **Sessions and recovery** — enrolling, removing, or disabling a factor
    rotates the session secret (signing out every other session and re-issuing
    the current one), exactly like a password change. There are no recovery
    codes; lockout recovery is local command-line access:
    `node src/reset-mfa.ts` clears both factors, `node src/reset-password.ts`
    resets the password and clears both factors. Login rate limiting (5 / 15 min
    per IP) applies across the password and second-factor steps; passkey
    verification failures count against the same limiter, as do forwarded TOTP
    codes. Current-password checks (password change, TOTP setup/disable,
    passkey add/remove) reserve an attempt before verification and use a
    10 / 15 min limiter, and TOTP enrolment code confirmation uses a 5 / 15 min
    limiter. Limiters are in-memory and reset on process restart.

## Input handling

- **SQL** — every query is parameterised (`?` placeholders). No string-built SQL.
- **HTML** — all user-controlled interpolated values pass through `escapeHtml`
  (server-generated numeric IDs are emitted directly).
- **CSS** — admin-supplied colour/gradient values pass through `sanitizeCss`,
  which strips everything outside `[a-zA-Z0-9#(),.%\s/-]` and removes any
  `url(...)` that does not point at `/assets/`. Removing `<`, `>`, `;`, `:`,
  quotes, and braces blocks `</style>` breakout and declaration injection. Local
  `url(...)` is preserved so the renderer can emit background shorthands such as
  `url(/assets/uploads/bg.jpg) center/cover no-repeat fixed`; `backgroundValue`
  also re-checks the stored path with `isSafeAssetRef`. Colour fields from
  `<input type="color">` are additionally checked with `isHexColor` before they
  are stored.
- **URLs** — link URLs must parse as `http:` or `https:` and may not contain
  control characters (CR/LF are stripped by `new URL()`, so they are rejected on
  the raw value). `faviconPath` and image-type `iconValue` must match a strict
  local `/assets/` path allow-list (no `%`, `..`, query, or backslash; external
  URLs are rejected, matching the `img-src 'self'` CSP).
- **Forwarded headers** — absolute URLs (canonical, `og:url`, JSON-LD, sitemap,
  vCard, WebFinger, short links, WebAuthn RP ID/origin) use `BASE_URL` when set.
  Otherwise the request's own `Host` header (set by the trusted proxy) and
  `X-Forwarded-Proto` are used. **`X-Forwarded-Host` is never trusted**: on
  proxies that pass it through it is client-controlled and would poison those
  URLs. **`BASE_URL` is required when `NODE_ENV=production`** (the app refuses to
  start without it), so production never derives these from request headers.
  The documented nginx config also overwrites `Host` and `X-Forwarded-For`; it
  must not pass a client-supplied `X-Forwarded-For` through unchanged.
- **Seeds** — `src/seed.ts` applies the same URL, asset-path, and OpenPGP-key
  validation as the admin routes before writing anything.
- **Backup restore** — an uploaded archive is size-capped (50 MB compressed,
  48 MB decompressed, 2000 entries, 1 MB seed, 16 MB per upload), parsed with a
  dependency-free tar reader that rejects absolute paths, traversal, symlinks,
  and device nodes, and validated in full before anything is written. Uploads
  must be JPEG/PNG/WebP by magic bytes and the archive filename's extension must
  match the detected type; SVG and disguised files are rejected, and upload
  names must be plain dot-free basenames.
- **Uploads** — validated by magic bytes (JPEG, PNG, WebP only), capped at 5 MB
  (8 MB for background images), and written under a random 16-byte hex filename.
  The client filename is never used, so it cannot influence the path. SVG is
  rejected. Replacing or removing a favicon/background deletes the previous file
  only when it lives under `/assets/uploads/` with a plain basename; bundled
  assets are never touched.
- **Background options** — size, position, repeat, and attachment are validated
  against fixed enums, so no user-supplied string reaches the stylesheet.
- **Short links** — a slug is 1–32 lowercase letters, digits, or inner hyphens;
  it must be unique and may not equal an app route (`admin`, `login`, `logout`,
  `health`, `assets`, `pgp`). `GET /<slug>` redirects (`302`, `Cache-Control: no-store`)
  only while the slug is active and only to a target that passes `isHttpUrl`;
  otherwise it falls through to the normal 404. The target is owner-controlled
  and already public as a link, so this adds no open-redirect surface.
- **Path traversal** — `/assets/uploads/*` is guarded by an explicit check that
  decodes the path and rejects `..`, NUL, and backslashes, on top of the static
  handler's own guard.
- **Passkeys / WebAuthn** — every browser-supplied field is base64url-validated
  and bounded: CBOR is depth-, length-, and bounds-checked (including tag
  nesting); only COSE EC2
  P-256 (ES256), RSA (RS256), and Ed25519 (EdDSA) keys are accepted and the key
  is checked with `createPublicKey`; registration and assertion verify the
  ceremony type, challenge (against the signed challenge cookie), origin, RP ID
  hash, user-presence and user-verification flags, signature, and sign counter.
  Attestation statements are intentionally not validated (single-user app; the
  credential public key is the trust anchor).
- **OpenPGP key** — the pasted value must be a single ASCII-armored
  `PGP PUBLIC KEY BLOCK` with a valid CRC24 checksum and OpenPGP packet stream.
  Private-key armor and secret-key packets are rejected, packet and partial-chunk
  counts are capped, and the key must contain a User ID with an email address.
  Only then is it stored (normalised) and served at `/pgp.asc`
  (`application/pgp-keys`, with `nosniff`). Web Key Directory lookups return the
  binary key only when the hash (and, for the advanced path, the email domain)
  matches a User ID email; everything else is a 404. The mail-based update
  protocol is not implemented.

## Response headers

Every response carries:

```
Content-Security-Policy: default-src 'self'; script-src 'self';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
  connect-src 'self'; form-action 'self'; frame-ancestors 'none';
  base-uri 'none'; object-src 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Permissions-Policy: geolocation=(), microphone=(), camera=()
Strict-Transport-Security: max-age=31536000; includeSubDomains   # when secure cookies are on
```

`style-src 'unsafe-inline'` is required: the public page emits a per-request
`<style>` block for the theme and inline `style` attributes for link colours.
There are no inline scripts — `script-src 'self'` is strict.

## CI and supply chain

- **Runtime dependencies** — exactly two (`hono`, `@hono/node-server`), pinned
  to exact versions; CI runs `npm audit --omit=dev --audit-level=high`.
- **Branch protection** — `main` requires a pull request and the required
  `Typecheck and test` check (strict: the branch must be up to date with
  `main`); force-pushes and deletions are blocked and admins are subject to the
  rule.
- **Code scanning and secrets** — CodeQL default code scanning is enabled;
  GitHub secret scanning includes push protection; Dependabot security updates
  cover npm, Docker and GitHub Actions.
- **Pinned inputs** — GitHub Actions are pinned to commit SHAs; the Docker base
  image is pinned by digest; production dependencies are installed with
  `npm ci --omit=dev --ignore-scripts`.

## Container hardening

- Runs as the non-root `node` user (uid 1000).
- `read_only: true` root filesystem, with a writable `/data` volume and tmpfs `/tmp`.
- `cap_drop: ALL`, `no-new-privileges: true`.
- No published ports; reachable only on the external network named in
  `PROXY_NETWORK` (default `proxy-net`).
- 256 MB memory limit, leaving headroom for async scrypt threads and a 48 MB
  backup decompression.
- Healthcheck on `/health`.

## Accepted risks

These are known and deliberate for a single-user personal page:

- **scrypt uses Node's defaults** (N=16384, r=8, p=1), below the OWASP
  recommendation of N=2^17. Acceptable for a single account with a strong
  password. Requests use the async `crypto.scrypt` (off the event loop); boot
  and CLI hashing stay synchronous. The container memory limit is 256 MB to
  leave room for hidden scrypt threads and a backup restore.
- **Bootstrap password is written to logs once.** A fresh install prints the
  generated one-time password to the container log so the owner can read it;
  restrict log access accordingly and change the password promptly (first login
  forces it). `reset-password.ts` with no argument does the same.
- **Public read-only routes are not rate-limited in the app.** Add request
  limits/caching at the reverse proxy/CDN for `/` and the discovery endpoints.
- **Request bodies are buffered before validation.** Every state-changing POST is
  size-capped before its body is read: text forms (`/admin/profile`,
  `/admin/theme`, `/admin/identity`, `/admin/links`, reorder/delete/remove
  routes, and the password routes) at 64 KB, `/admin/pgp` at 512 KB, `/login` at
  16 KB (and rate-limited), image uploads at 6 MB, backgrounds at 9 MB, and backup
  restore at 51 MB. The large caps apply only to authenticated routes.
- **WKD publishes the key as stored.** The key is served unmodified, so every
  User ID (and its email address) in it is public and becomes a WKD lookup hash.
  The mail-based key update and confirmation protocol is not implemented; key
  changes are made in the admin panel.
- **No account lockout beyond the IP rate limit.** A distributed attacker with
  many source IPs is not throttled. The in-memory limiter is bounded and resets
  on restart.
- **TOTP secret is stored unencrypted in the database.** `auth.totp_secret` is a
  base32 shared secret (an active secret, or a pending setup secret). It lives in
  the same local SQLite file as the password hash and session secret, which is
  never committed or served; anyone with read access to `data/` could generate
  codes.
- **Passkeys are bound to the configured domain and require JavaScript.** The
  RP ID/origin comes from `BASE_URL` (or the request when unset). Changing the
  domain invalidates enrolled passkeys (remove and re-enrol). Passkey sign-in
  and enrolment use a small external script (`public/js/auth.js`); the password
  and TOTP flows work without JavaScript.
- **WebAuthn attestation is not validated.** Registration accepts any authenticator
  that produces a valid credential key with user presence and verification; the
  authenticator's model and provenance are not attested.
- **No device-trust / "remember this computer" option.** Every login with TOTP
  needs a fresh code; every login with a passkey needs the authenticator's user
  verification. There are no one-time recovery codes — use the container CLI
  (`reset-mfa.ts` / `reset-password.ts`) if a factor is lost.
- **Pending-login cookie is stateless.** After a correct password with TOTP
  enabled, a signed 5-minute pending cookie proves the first factor; a copied
  cookie is useless without the TOTP code and is cleared on successful login.
- **`ADMIN_PASSWORD` rotation preserves enrolled factors.** Changing the
  environment password (or restarting with it) rotates the password and session
  secret but does not clear TOTP or passkeys; use `reset-password.ts` /
  `reset-mfa.ts` to clear factors.
- **No audit log.** Single-user app; changes are not recorded.

## Reporting

This is a personal project. If you find a vulnerability, open a private security
advisory on the repository rather than a public issue.
