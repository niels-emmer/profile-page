# Using profile-page

A feature-by-feature guide to the admin panel and what the app publishes. For
the route/format reference see [API.md](API.md); for installation,
configuration and upgrades see [DEPLOYMENT.md](DEPLOYMENT.md).

## Editing your profile

Everything is edited from the built-in admin panel — no config files, no redeploys.

1. Open **`/admin`** on your site (e.g. `https://example.com/admin`, or
   `http://localhost:3000/admin` locally). You are redirected to `/login`.
2. Sign in. A fresh install generates a random one-time bootstrap password and
   prints it once to the container logs (`docker compose logs profile-page`);
   the first visit to `/admin` then asks you to pick your own secure password.
   You can then add two-factor authentication or a passkey in **Security**.
3. Edit and save — changes appear on the public page immediately.

## Admin sections

| Section | What it does |
|---|---|
| **Profile** | Name, tagline, and description |
| **Identity** | Optional job title, employer, alumni, expertise, and public email/phone, published as structured data and in the contact card |
| **Theme** | Default light/dark/system, whether visitors can switch, and text/accent colours |
| **Avatar** | Upload a square image (shown as a circle) |
| **Preview** | Generate a 1200×630 social preview card (name, tagline, avatar on the accent colour) shown when your page is shared, or upload your own |
| **Favicon** | Upload a browser-tab icon (centre-cropped to a 512×512 PNG in your browser) |
| **Background** | Per-theme background image with opacity, a solid colour behind it, and size/position/tiling/scroll options |
| **OpenPGP** | Paste an ASCII-armored public key to publish it at `/pgp.asc` and make it auto-discoverable via Web Key Directory (private keys are rejected) |
| **Links** | Global options (show extra info on hover, open links in a new window), plus add, edit, delete, and drag-to-reorder your link buttons, with an optional "more info" description and short-link slug |
| **Backup & restore** | Download or restore the whole profile as a `.tar.gz` |
| **Security** | Change your admin password, enrol an authenticator app (TOTP), and add or remove passkeys |

## Identity and discoverability

The **Identity** section holds optional facts about you: an alternate name
("also known as"), job title, employer, alumni of, knows about (expertise), and
public email/phone. Each one is optional and omitting it removes it from every
output — no empty fields are published.

When set, they are published in:

- the homepage **schema.org JSON-LD** (`ProfilePage` wrapping a `Person`):
  `alternateName`, `jobTitle`, `worksFor`, `alumniOf`, `knowsAbout`, `email`,
  `telephone`;
- the **h-card microformats** on the page (`p-job-title`, `p-org`);
- **Open Graph** profile meta (`profile:first_name`, `profile:last_name`);
- the **vCard** (`/contact.vcf`, as `ROLE`/`ORG`/`EMAIL`/`TEL`), the **JSON
  summary** (`/contact.json`), and the **`llms.txt`** `Facts` block.

All of it is editable from the admin panel and travels with backup and seed.
Exact field names and outputs: [API.md](API.md#contact-and-discovery-endpoints).

## Link icons

Each link has an **Icon type** selector that shows only the relevant fields:

- **Font Awesome** — an *Icon font-awesome code* field (with a link to the
  [Font Awesome search](https://fontawesome.com/search) in a new tab) and an
  *Icon colour* field. The bundled set is
  [Font Awesome Free 6.7.1](https://fontawesome.com/) — solid, regular, and
  brand icons. Copy a class and paste it in, e.g. `fa-solid fa-globe`,
  `fa-brands fa-github`, or `fa-regular fa-envelope`. Include the family prefix
  (`fa-solid`, `fa-regular`, or `fa-brands`) or the icon will not render.
- **Image path** — an *Icon path* field plus an **Upload icon** button that
  resizes and converts your graphic in the browser and fills the path for you.
  You can also use a bundled asset such as `/assets/icons/github.svg` (the
  [Simple Icons](https://simpleicons.org/) brand icons) or any file under
  `/assets/uploads/`.

## Link options

At the top of the **Links** section two checkboxes apply to every link:

- **Show extra info on hover** (on by default) — when off, the public page omits
  the hover/focus card markup entirely and links are plain buttons.
- **Open links in a new window** (on by default) — when off, links open in the
  same tab (`target="_blank"` is omitted).

## Link descriptions

Give any link an optional description written in a small, safe Markdown subset
(bold, italic, lists, rules, inline code — no HTML, links, or images). On a
hover-capable device the button reveals a card with the icon at double size, the
title, the description, and a footer with plain **Open:** text followed by the
URL as a link (without the scheme, dashed underline turning solid on hover).
Touch devices keep plain tap-to-open; the hover card is desktop-only
(`@media (hover: hover)`). The rationale and the exact subset are in
[governance/decisions.md](governance/decisions.md#adr-015-safe-markdown-subset-for-link-descriptions-and-a-css-hover-card).

## Short links

Each link can publish a short address too. Enter a slug such as `matrix` in the
**Short link** field to make `<your-domain>/matrix` redirect to the link's real
URL.

- Slugs are 1–32 characters: lowercase letters, numbers, and inner hyphens.
  Input is trimmed and lowercased.
- A slug must be unique across links. `admin`, `login`, `logout`, `health`,
  `assets`, and `pgp` are reserved so a short link can never shadow an app route.
- The editor checks availability when you leave the field and again on **Save
  link**; a duplicate is not saved.
- There is no separate short-link screen. The slug belongs to its link, so
  changing or clearing it — or deleting the link — frees the old slug.
- While a slug is active, the button itself opens the short URL and the hover
  card's `Open:` footer shows it instead of the raw target. The short URL
  302-redirects, so the target can change without breaking a shared link.

Route and storage details: [API.md](API.md#short-links).

## Favicon and backgrounds

Upload a favicon and it is centre-cropped to a 512×512 PNG in your browser.
Upload a background per theme (dark and light) and it is resized and converted
to WebP in the browser, with fill/fit/stretch, nine anchor points, tiling,
scroll/fixed, and an image opacity laid over a solid background colour. The
favicon and uploaded background images are included in backups.

## Preview image

Generate a 1200×630 social preview card (avatar, name, tagline on the accent
colour) in the browser, or upload your own. It is served as
`og:image`/`twitter:image` so shared links on Discord, Slack, iMessage, or X
show the card.

## QR code share

Click your avatar to open a modal with a QR code for your page URL, the URL as
text, and a link to make your own page. The modal is pure CSS (`:target`), so it
works without JavaScript; a small script adds focus handling and Escape.

## Themes

Set a default of light, dark, or system (follow the visitor's OS), and
optionally let visitors switch for themselves with a bottom-right switcher that
remembers their choice. Per-theme text/accent colours and backgrounds are in the
**Theme** and **Background** sections.

## Two-factor authentication and passkeys

Everything is managed in the admin **Security** section:

- **Authenticator app (TOTP)** — enter your current password and click **Set up
  authenticator app**, scan the QR code (or enter the manual key) with any
  standard authenticator app (Google Authenticator, Aegis, 1Password, …), and
  confirm with a generated 6-digit code. Codes are standard RFC 6238: SHA-1, 6
  digits, 30-second step with ±1 step drift; a code cannot be replayed.
  Disabling requires your current password.
- **Passkeys** — give the passkey a name, enter your current password, and
  click **Add passkey**. Your browser prompts for Touch ID, Windows Hello, a
  security key, or a synced passkey (iCloud/Google). Passkeys are discoverable
  and require user verification, so **Sign in with passkey** on `/login` needs
  no password and no code. You can enrol multiple devices; removing one requires
  your current password.

How login behaves once a factor exists:

- With TOTP enabled, the password leads to a second step asking for the code.
- With a passkey enrolled, `/login` offers **Sign in with passkey**; the password
  alone is refused. A passkey is a complete factor — when both are enabled,
  passkey sign-in does not also ask for a TOTP code, while password + code still
  works.
- Adding, removing, or disabling a factor rotates the session secret, signing
  out every other session and keeping the current one. Enrolling or removing a
  factor requires your current password.

Passkeys need HTTPS (or `localhost`) and a browser/device with WebAuthn support;
they are bound to the site's domain, so set `BASE_URL` and keep the domain
stable — changing it invalidates enrolled passkeys. Second-factor state lives in
the database (`data/profile.db`) and is **not** part of the content backup or
seed files. Operational notes: [DEPLOYMENT.md](DEPLOYMENT.md#second-factors-totp-and-passkeys).

## Forgot your password or second factor?

Reset from the container, then restart so the app picks it up (these also sign
out every session). The commands are in
[DEPLOYMENT.md](DEPLOYMENT.md#configuration):

```bash
docker exec -it profile-page node src/reset-password.ts   # generates and prints a password, clears TOTP + passkeys
docker exec -it profile-page node src/reset-mfa.ts        # clears TOTP + passkeys, keeps the password
docker compose restart profile-page
```

With no argument, `reset-password.ts` prints a generated password once and the
next `/admin` visit forces a change. Pass a new password as the first argument
to set it directly (it is not echoed).

## OpenPGP key and Web Key Directory

In the admin **OpenPGP** section, paste an ASCII-armored **public** key (private
keys are rejected). It is published at `https://<your-domain>/pgp.asc` and reused
by the discovery endpoints.

**Web Key Directory (WKD)** lets mail clients look the key up by email address:

- **Direct method:** `https://<your-domain>/.well-known/openpgpkey/hu/<hash>` —
  no DNS changes needed.
- **Advanced method:**
  `https://openpgpkey.<your-domain>/.well-known/openpgpkey/<your-domain>/hu/<hash>`
  — point the `openpgpkey` subdomain at this app if you want clients to try it
  first (clients fall back to the direct method).
- **Policy files:** `/.well-known/openpgpkey/policy` and
  `/.well-known/openpgpkey/<domain>/policy`.
- `<hash>` is `zbase32(SHA-1(ASCII-lower-cased local part))`; lookups work for
  the email addresses in the key's User IDs.

If your profile page is on the same domain as your email address (for example
`you@example.com` and `https://example.com`), WKD-capable mail clients such as
GnuPG and Thunderbird automatically discover and use your key for that address.
Keys are managed here; the mail-based update protocol is not implemented. See
the [OpenPGP Web Key Directory specification](https://datatracker.ietf.org/doc/draft-koch-openpgp-webkey-service/)
for details. The key is also linked from the vCard, JSON, WebFinger, and
`llms.txt`.

## Crawler and agent files

The site serves machine-readable discovery surfaces alongside the page:

- `robots.txt` and `sitemap.xml` (with `lastmod`), plus a canonical link and
  `theme-color`.
- `llms.txt` with an identity `Facts` block and the link list.
- schema.org `ProfilePage`/`Person` JSON-LD, h-card microformats, Open Graph
  profile meta, and a `Link` header advertising the contact/PGP alternates.
- Contact exchange: a one-click vCard (`/contact.vcf`), a JSON summary
  (`/contact.json`), and a WebFinger probe (`/.well-known/webfinger`).
- Site-verification files served from `data/root/`.

Exact routes, payloads, and formats: [API.md](API.md#contact-and-discovery-endpoints).

## Backup and restore

Download the whole profile (content, theme, identity, OpenPGP key, and images)
as a `.tar.gz` and restore it later from the admin **Backup & restore** section.
Restore is destructive; download a fresh backup first. Archive contents,
validation, and filesystem-level backups: [DEPLOYMENT.md](DEPLOYMENT.md#backup-and-restore-from-the-admin-panel).
