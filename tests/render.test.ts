import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  backgroundValue,
  escapeHtml,
  imageMime,
  renderAdminPage,
  renderLlmsTxt,
  renderLoginPage,
  renderProfilePage,
  renderRobotsTxt,
  renderSetPasswordPage,
  renderSitemap,
  sanitizeCss,
} from '../src/render.ts';
import type { BackgroundSettings, Link, Profile, ThemeSettings } from '../src/types.ts';

const noBackground: BackgroundSettings = {
  imagePath: null,
  size: 'cover',
  position: 'center',
  repeat: 'no-repeat',
  attachment: 'scroll',
  color: null,
  opacity: 100,
};

const profile: Profile = {
  name: 'Test <User>',
  tagline: 'Tag & line',
  description: 'Desc "quoted"',
  avatarPath: null,
};

const theme: ThemeSettings = {
  backgroundDark: '#000000',
  backgroundLight: '#ffffff',
  textDark: '#ffffff',
  textLight: '#222222',
  accentColor: '#0085ff',
  faviconPath: '/assets/favicon.png',
  ogImagePath: null,
  backgroundImageDark: { ...noBackground },
  backgroundImageLight: { ...noBackground },
  defaultMode: 'system',
  visitorToggle: false,
};

const link: Link = {
  id: 1,
  position: 0,
  text: 'GitHub',
  url: 'https://github.com/example',
  description: '',
  shortlink: null,
  iconType: 'fa',
  iconValue: 'fa-brands fa-github',
  iconColor: null,
  textColor: '#ffffff',
  colorMode: 'solid',
  colorFrom: '#0085ff',
  colorTo: '#0085ff',
  borderColor: null,
};

test('escapeHtml escapes every special character', () => {
  assert.equal(escapeHtml(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('sanitizeCss strips markup and non-local url() payloads', () => {
  const cleaned = sanitizeCss('</style><script>alert(1)</script>');
  assert.ok(!cleaned.includes('<') && !cleaned.includes('>'));
  assert.equal(sanitizeCss('url(javascript:alert(1))'), '');
  assert.equal(sanitizeCss('url(//evil.example/x.png)'), '');
  assert.equal(sanitizeCss('url(/assets/../secret)'), '');
  assert.equal(
    sanitizeCss('url(/assets/x.png) url(https://evil.example)').trim(),
    'url(/assets/x.png)',
  );
});

test('sanitizeCss preserves a local background shorthand', () => {
  const value = 'url(/assets/uploads/background.jpg) center/cover no-repeat fixed';
  assert.equal(sanitizeCss(value), value);
});

test('renderProfilePage bakes a forced default theme into the markup', () => {
  const html = renderProfilePage({
    profile,
    links: [],
    theme: { ...theme, defaultMode: 'dark' },
    baseUrl: 'https://example.com',
  });
  assert.match(html, /<html lang="en" data-theme="dark">/);
  assert.match(html, /:root\[data-theme='dark'\]\{--bg:#000000;--fg:#ffffff;\}/);
  assert.match(html, /:root:not\(\[data-theme\]\)\{--bg:#000000;--fg:#ffffff;\}/);
});

test('renderProfilePage follows the OS when the default is system', () => {
  const html = renderProfilePage({ profile, links: [], theme, baseUrl: 'https://example.com' });
  assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, /data-theme="/);
});

test('renderProfilePage renders the switcher only when visitor selection is on', () => {
  const off = renderProfilePage({ profile, links: [], theme, baseUrl: 'https://example.com' });
  assert.doesNotMatch(off, /data-theme-switcher/);
  assert.doesNotMatch(off, /theme\.js/);

  const on = renderProfilePage({
    profile,
    links: [],
    theme: { ...theme, visitorToggle: true },
    baseUrl: 'https://example.com',
  });
  assert.match(on, /<html lang="en" data-theme-toggle="on">/);
  assert.match(on, /data-theme-switcher/);
  assert.match(on, /data-theme-value="light"/);
  assert.match(on, /data-theme-value="dark"/);
  assert.match(on, /data-theme-value="system"/);
  assert.match(on, /<script src="\/assets\/js\/theme\.js"><\/script>/);
});

test('renderProfilePage includes content, escapes it, and applies the theme', () => {
  const html = renderProfilePage({ profile, links: [link], theme, baseUrl: 'https://example.com' });
  assert.match(html, /Test &lt;User&gt;/);
  assert.match(html, /Tag &amp; line/);
  assert.match(html, /Desc &quot;quoted&quot;/);
  assert.match(html, /href="https:\/\/github\.com\/example"/);
  assert.match(html, /--accent:#0085ff/);
  assert.match(html, /\/assets\/default-avatar\.svg/);
  assert.match(html, /class="badge"/);
});

test('renderProfilePage uses an uploaded avatar for the image and og:image', () => {
  const html = renderProfilePage({
    profile: { ...profile, avatarPath: '/assets/uploads/avatar.jpg' },
    links: [],
    theme,
    baseUrl: 'https://example.com',
  });
  assert.match(html, /src="\/assets\/uploads\/avatar\.jpg"/);
  assert.match(html, /og:image" content="https:\/\/example\.com\/assets\/uploads\/avatar\.jpg"/);
});

test('renderProfilePage prefers the preview image for og:image and twitter:image', () => {
  const html = renderProfilePage({
    profile,
    links: [],
    theme: { ...theme, ogImagePath: '/assets/uploads/preview.png' },
    baseUrl: 'https://example.com',
  });
  assert.match(html, /og:image" content="https:\/\/example\.com\/assets\/uploads\/preview\.png"/);
  assert.match(html, /twitter:image" content="https:\/\/example\.com\/assets\/uploads\/preview\.png"/);
});

test('renderProfilePage renders image and font-awesome icons', () => {
  const imageLink: Link = { ...link, iconType: 'image', iconValue: '/assets/uploads/icon.svg' };
  const html = renderProfilePage({ profile, links: [imageLink, link], theme, baseUrl: 'https://example.com' });
  assert.match(html, /<img alt="" class="icon hvr-icon" src="\/assets\/uploads\/icon\.svg">/);
  assert.match(html, /class="icon hvr-icon fa-brands fa-github"/);
});

test('renderProfilePage renders a hover card with icon, title, description, and open link', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, description: '**Bold** note' }],
    theme,
    baseUrl: 'https://example.com',
  });
  assert.match(html, /class="button-entrance link-hover-item"/);
  assert.match(html, /<div class="link-hover-card">/);
  assert.match(html, /class="icon hvr-icon link-hover-icon fa-brands fa-github"/);
  assert.match(html, /<span class="link-hover-title">GitHub<\/span>/);
  assert.match(
    html,
    /<div class="link-hover-description"><p><strong>Bold<\/strong> note<\/p><\/div>/,
  );
  assert.match(
    html,
    /<span class="link-hover-open">Open: <a rel="noopener noreferrer nofollow noindex" href="https:\/\/github\.com\/example" target="_blank">github\.com\/example<\/a><\/span>/,
  );
});

test('renderProfilePage hides the hover card when showHoverInfo is off', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, description: '**Bold** note' }],
    theme,
    linkSettings: { showHoverInfo: false, openInNewWindow: true },
    baseUrl: 'https://example.com',
  });
  assert.doesNotMatch(html, /link-hover/);
  assert.match(html, /<div style="--delay: 1s" class="button-entrance"><a /);
  assert.match(html, /class="button button-hover icon-hover"[^>]*target="_blank"/);
});

test('renderProfilePage omits target=_blank when openInNewWindow is off', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, description: '**Bold** note' }],
    theme,
    linkSettings: { showHoverInfo: true, openInNewWindow: false },
    baseUrl: 'https://example.com',
  });
  assert.match(html, /<div class="link-hover-card">/);
  assert.doesNotMatch(html, /href="https:\/\/github\.com\/example"[^>]*target="_blank"/);
});

test('renderProfilePage renders plain same-window links with both options off', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, description: '**Bold** note' }],
    theme,
    linkSettings: { showHoverInfo: false, openInNewWindow: false },
    baseUrl: 'https://example.com',
  });
  assert.doesNotMatch(html, /link-hover/);
  assert.doesNotMatch(html, /href="https:\/\/github\.com\/example"[^>]*target="_blank"/);
  assert.match(html, /<a class="button button-hover icon-hover"[^>]*href="https:\/\/github\.com\/example">/);
});

test('renderProfilePage keeps the card but omits an empty description', () => {
  const html = renderProfilePage({ profile, links: [link], theme, baseUrl: 'https://example.com' });
  assert.match(html, /<div class="link-hover-card">/);
  assert.doesNotMatch(html, /link-hover-description/);
  assert.match(html, /Open: <a [^>]*>github\.com\/example<\/a>/);
});

test('the hover-card open link drops http and https schemes', () => {
  const http = renderProfilePage({
    profile,
    links: [{ ...link, url: 'http://teamrockstars.nl' }],
    theme,
    baseUrl: 'https://example.com',
  });
  assert.match(http, /Open: <a [^>]*>teamrockstars\.nl<\/a>/);
});

test('an active short link is used by the button and the hover card', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, shortlink: 'matrix' }],
    theme,
    baseUrl: 'https://example.com',
  });
  // The button and the footer both open and show the short link.
  assert.match(
    html,
    /<a class="button button-hover icon-hover" style="[^"]*" rel="noopener noreferrer nofollow noindex" href="https:\/\/example\.com\/matrix" target="_blank">/,
  );
  assert.match(
    html,
    /<span class="link-hover-open">Open: <a rel="noopener noreferrer nofollow noindex" href="https:\/\/example\.com\/matrix" target="_blank">example\.com\/matrix<\/a><\/span>/,
  );
});

test('renderProfilePage escapes hostile link descriptions', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, description: '<script>alert(1)</script> [x](javascript:alert(1))' }],
    theme,
    baseUrl: 'https://example.com',
  });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /\[x\]\(javascript:alert\(1\)\)/);
});

test('the hover card icon inherits the card colour, not the button icon colour', () => {
  const html = renderProfilePage({
    profile,
    links: [{ ...link, iconColor: '#123456' }],
    theme,
    baseUrl: 'https://example.com',
  });
  // The button keeps its explicit icon colour; the card copy must not repeat it.
  assert.equal(html.match(/color: #123456/g)?.length, 1);
  assert.match(
    html,
    /class="icon hvr-icon link-hover-icon fa-brands fa-github"><\/i><span class="link-hover-title">GitHub<\/span>/,
  );
});

test('imageMime maps the file extension to a MIME type', () => {
  assert.equal(imageMime('/assets/favicon.png'), 'image/png');
  assert.equal(imageMime('/assets/uploads/x.jpg'), 'image/jpeg');
  assert.equal(imageMime('/assets/uploads/x.jpeg'), 'image/jpeg');
  assert.equal(imageMime('/assets/uploads/x.webp'), 'image/webp');
  assert.equal(imageMime('/assets/uploads/x.svg'), 'image/svg+xml');
  assert.equal(imageMime('/assets/uploads/x'), 'image/png');
});

test('backgroundValue layers the image over the base and defaults to the base alone', () => {
  assert.equal(backgroundValue('#000000', noBackground), '#000000');
  const layered = backgroundValue('#000000', {
    imagePath: '/assets/uploads/bg.webp',
    size: 'stretch',
    position: 'top left',
    repeat: 'repeat',
    attachment: 'fixed',
    color: null,
    opacity: 100,
  });
  assert.equal(
    layered,
    'url(/assets/uploads/bg.webp) top left/100% 100% repeat fixed, #000000',
  );
});

test('backgroundValue uses the colour behind the image and fades it by opacity', () => {
  const opaque = backgroundValue('#000000', {
    ...noBackground,
    imagePath: '/assets/uploads/bg.webp',
    color: '#112233',
  });
  assert.equal(opaque, 'url(/assets/uploads/bg.webp) center/cover no-repeat scroll, #112233');

  const faded = backgroundValue('#000000', {
    ...noBackground,
    imagePath: '/assets/uploads/bg.webp',
    color: '#112233',
    opacity: 40,
  });
  assert.equal(
    faded,
    'linear-gradient(rgba(17, 34, 51, 0.6), rgba(17, 34, 51, 0.6)), url(/assets/uploads/bg.webp) center/cover no-repeat scroll, #112233',
  );
});

test('backgroundValue uses the colour as the base when there is no image', () => {
  assert.equal(backgroundValue('#000000', { ...noBackground, color: '#112233' }), '#112233');
});

test('renderProfilePage emits the favicon MIME, apple-touch-icon, and background layer', () => {
  const html = renderProfilePage({
    profile,
    links: [],
    theme: {
      ...theme,
      faviconPath: '/assets/uploads/fav.webp',
      backgroundImageDark: { ...noBackground, imagePath: '/assets/uploads/dark.webp' },
    },
    baseUrl: 'https://example.com',
  });
  assert.match(html, /<link rel="icon" type="image\/webp" href="\/assets\/uploads\/fav\.webp">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/assets\/uploads\/fav\.webp">/);
  assert.match(html, /--bg:url\(\/assets\/uploads\/dark\.webp\) center\/cover no-repeat scroll, #000000/);
});

test('renderProfilePage emits canonical, theme-color, and ProfilePage JSON-LD', () => {
  const html = renderProfilePage({ profile, links: [link], theme, baseUrl: 'https://example.com' });
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.com\/">/);
  assert.match(html, /<meta name="theme-color" content="#0085ff">/);
  assert.match(html, /<link rel="alternate" type="text\/vcard" href="\/contact\.vcf">/);
  assert.match(html, /<link rel="alternate" type="application\/json" href="\/contact\.json">/);
  assert.match(html, /<link rel="me" href="https:\/\/github\.com\/example">/);
  assert.match(html, /<p class="contact-link"><a href="\/contact\.vcf">Add to contacts<\/a><\/p>/);
  assert.match(html, /<script type="application\/ld\+json">/);
  const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? '';
  const data = JSON.parse(json) as {
    '@type': string;
    url: string;
    mainEntity: {
      '@type': string;
      '@id': string;
      name: string;
      givenName: string;
      familyName: string;
      url: string;
      sameAs: string[];
    };
  };
  assert.equal(data['@type'], 'ProfilePage');
  assert.equal(data.url, 'https://example.com/');
  assert.equal(data.mainEntity['@type'], 'Person');
  assert.equal(data.mainEntity['@id'], 'https://example.com/#person');
  assert.equal(data.mainEntity.name, 'Test <User>');
  assert.equal(data.mainEntity.givenName, 'Test');
  assert.equal(data.mainEntity.familyName, '<User>');
  assert.equal(data.mainEntity.url, 'https://example.com/');
  assert.deepEqual(data.mainEntity.sameAs, ['https://github.com/example']);
});

test('renderProfilePage publishes identity facts as structured data, h-card, and og:profile', () => {
  const html = renderProfilePage({
    profile,
    links: [link],
    theme,
    entity: {
      alternateName: 'Zaph',
      jobTitle: 'Cloud Architect',
      worksFor: 'Rockstars',
      alumniOf: ['TU Delft'],
      knowsAbout: ['Cloud', 'Platform engineering'],
      email: 'me@example.com',
      telephone: '+31 6 1234',
    },
    baseUrl: 'https://example.com',
  });

  const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? '';
  const person = (JSON.parse(json) as { mainEntity: Record<string, unknown> }).mainEntity;
  assert.equal(person['alternateName'], 'Zaph');
  assert.equal(person['jobTitle'], 'Cloud Architect');
  assert.deepEqual(person['worksFor'], { '@type': 'Organization', name: 'Rockstars' });
  assert.deepEqual(person['alumniOf'], [{ '@type': 'Organization', name: 'TU Delft' }]);
  assert.deepEqual(person['knowsAbout'], ['Cloud', 'Platform engineering']);
  assert.equal(person['email'], 'me@example.com');
  assert.equal(person['telephone'], '+31 6 1234');

  // Microformats2 h-card for IndieWeb/agent parsers.
  assert.match(html, /class="column h-card"/);
  assert.match(html, /class="fadein p-name"/);
  assert.match(html, /class="u-url u-uid" href="https:\/\/example\.com\/"/);
  assert.match(html, /class="rounded-avatar fadein u-photo"/);
  assert.match(html, /class="p-note"/);
  assert.match(html, /class="p-job-title" value="Cloud Architect"/);
  assert.match(html, /class="p-org" value="Rockstars"/);

  // Open Graph profile extension.
  assert.match(html, /<meta property="og:type" content="profile">/);
  assert.match(html, /<meta property="profile:first_name" content="Test">/);
  assert.match(html, /<meta property="profile:last_name" content="&lt;User&gt;">/);
});

test('renderProfilePage omits identity facts when none are configured', () => {
  const html = renderProfilePage({ profile, links: [], theme, baseUrl: 'https://example.com' });
  assert.doesNotMatch(html, /p-job-title/);
  assert.doesNotMatch(html, /"jobTitle"/);
  assert.doesNotMatch(html, /"worksFor"/);
  assert.doesNotMatch(html, /"knowsAbout"/);
  // givenName/familyName still come from the name itself.
  assert.match(html, /"givenName":"Test"/);
});

test('JSON-LD cannot break out of the script element', () => {
  const html = renderProfilePage({
    profile: { ...profile, name: '</script><script>alert(1)</script>' },
    links: [],
    theme,
    baseUrl: 'https://example.com',
  });
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.match(html, /\\u003c\/script>/);
});

test('renderRobotsTxt allows the page and points at the sitemap', () => {
  const txt = renderRobotsTxt('https://example.com');
  assert.match(txt, /User-agent: \*/);
  assert.match(txt, /Allow: \//);
  assert.match(txt, /Disallow: \/admin/);
  assert.match(txt, /Sitemap: https:\/\/example\.com\/sitemap\.xml/);
});

test('renderSitemap lists the canonical URL', () => {
  const xml = renderSitemap('https://example.com');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<loc>https:\/\/example\.com\/<\/loc>/);
});

test('renderSitemap includes a lastmod when the profile has been updated', () => {
  assert.match(
    renderSitemap('https://example.com', '2026-01-02 03:04:05'),
    /<lastmod>2026-01-02T03:04:05Z<\/lastmod>/,
  );
  assert.doesNotMatch(renderSitemap('https://example.com'), /<lastmod>/);
});

test('renderLlmsTxt summarises the profile and links', () => {
  const txt = renderLlmsTxt(profile, [link], 'https://example.com');
  // Plain-text output: markdown structure (including angle brackets) is stripped.
  assert.match(txt, /^# Test User/);
  assert.match(txt, /- \[GitHub\]\(https:\/\/github\.com\/example\)/);
  assert.match(txt, /Canonical page: https:\/\/example\.com\//);
});

test('renderLlmsTxt escapes markdown-breaking characters', () => {
  const txt = renderLlmsTxt(
    { ...profile, name: 'A\nB' },
    [{ ...link, text: 'Bad](x) [link' }],
    'https://example.com',
  );
  assert.match(txt, /^# A B/);
  assert.match(txt, /- \[Badx link\]\(https:\/\/github\.com\/example\)/);
});

test('renderLlmsTxt includes a collapsed link description', () => {
  const txt = renderLlmsTxt(
    profile,
    [{ ...link, description: 'Two\nlines **bold**' }],
    'https://example.com',
  );
  assert.match(txt, /- \[GitHub\]\(https:\/\/github\.com\/example\) — Two lines \*\*bold\*\*/);
});

test('renderLlmsTxt publishes identity facts and machine endpoints', () => {
  const txt = renderLlmsTxt(profile, [link], 'https://example.com', {
    alternateName: 'Zaph',
    jobTitle: 'Cloud Architect',
    worksFor: 'Rockstars',
    alumniOf: ['TU Delft'],
    knowsAbout: ['Cloud'],
    email: 'me@example.com',
    telephone: '',
  });
  assert.match(txt, /## Facts/);
  assert.match(txt, /- Job title: Cloud Architect/);
  assert.match(txt, /- Works for: Rockstars/);
  assert.match(txt, /- Alumni of: TU Delft/);
  assert.match(txt, /- Knows about: Cloud/);
  assert.match(txt, /## Machine-readable/);
  assert.match(txt, /- vCard: https:\/\/example\.com\/contact\.vcf/);
});

test('renderLoginPage includes the CSRF token and error message', () => {
  const html = renderLoginPage('token-123', 'Incorrect password.');
  assert.match(html, /name="csrf" value="token-123"/);
  assert.match(html, /Incorrect password\./);
});

test('renderSetPasswordPage includes the CSRF token, password fields, and error', () => {
  const html = renderSetPasswordPage('token-123', 'Too short.');
  assert.match(html, /name="csrf" value="token-123"/);
  assert.match(html, /action="\/admin\/set-password"/);
  assert.match(html, /name="newPassword"/);
  assert.match(html, /name="confirmPassword"/);
  assert.match(html, /Too short\./);
});

test('renderAdminPage includes every form and the saved banner', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    csrfToken: 'token-123',
    saved: true,
    passwordManagedByEnv: false,
  });
  assert.match(html, /action="\/admin\/profile"/);
  assert.match(html, /action="\/admin\/theme"/);
  assert.match(html, /name="defaultMode"/);
  assert.match(html, /name="visitorToggle"/);
  assert.match(html, /action="\/admin\/avatar"/);
  assert.match(html, /action="\/admin\/links"/);
  assert.match(html, /action="\/admin\/links\/1\/delete"/);
  assert.match(html, /action="\/admin\/links\/reorder"/);
  assert.match(html, /action="\/admin\/ogimage"/);
  assert.match(html, /action="\/admin\/password"/);
  assert.match(html, /data-icon-type-form/);
  assert.match(html, /data-icon-value-label/);
  assert.match(html, /data-icon-upload-trigger/);
  assert.match(html, /fontawesome\.com\/search/);
  assert.match(html, /Saved\./);
  assert.match(html, /GitHub/);
});

test('renderAdminPage groups security factor controls for consistent spacing', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
    totpEnabled: false,
    totpSecret: '',
    passkeys: [
      { id: 1, label: 'Laptop', createdAt: '2026-12-25 00:00:00', lastUsedAt: null },
    ],
  });
  // The add-passkey controls sit in an admin-form stack so each field and the
  // action row get the standard 1rem gap.
  assert.match(
    html,
    /<div class="admin-form">\s*<label class="admin-field">Passkey name[\s\S]*?name="passkeyCurrentPassword"[\s\S]*?data-passkey-register[\s\S]*?<\/div>/,
  );
  // The Security card orders password form → TOTP → passkeys as spaced blocks.
  assert.match(html, /action="\/admin\/password"[\s\S]*?Two-factor authentication[\s\S]*?Passkeys/);
  assert.match(html, /data-confirm="Remove this passkey\?"/);
});

test('renderAdminPage renders the short-link field with the site prefix', () => {
  const html = renderAdminPage({
    profile,
    links: [{ ...link, shortlink: 'matrix' }],
    theme,
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
    baseUrl: 'https://example.com/',
  });
  assert.match(html, /Short link \(optional, example\.com\/\)/);
  assert.match(html, /name="shortlink" value="matrix"/);
  assert.match(html, /data-shortlink-check="\/admin\/shortlink\/check"/);
  // The link editor and the add-link form each have the field.
  assert.equal(html.match(/name="shortlink"/g)?.length, 2);
});

test('renderAdminPage renders link options above the link list', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    linkSettings: { showHoverInfo: false, openInNewWindow: true },
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
  });
  const options = html.indexOf('action="/admin/links/options"');
  const firstLink = html.indexOf('<details class="link-card"');
  assert.ok(options > 0 && firstLink > options);
  assert.match(html, /<input type="checkbox" name="showHoverInfo"> Show extra info on hover/);
  assert.match(html, /<input type="checkbox" name="openInNewWindow" checked> Open links in a new window/);
  assert.match(html, /<button type="submit" class="admin-button">Save link options<\/button>/);
  // The per-link new-window checkbox is gone; the global option owns it.
  assert.doesNotMatch(html, /name="newWindow"/);
  assert.equal(html.match(/name="showHoverInfo"/g)?.length, 1);
});

test('renderAdminPage renders the link description as an escaped textarea', () => {
  const html = renderAdminPage({
    profile,
    links: [{ ...link, description: '**A** & <b>' }],
    theme,
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
  });
  assert.match(html, /More info \(optional\)/);
  assert.match(
    html,
    /<textarea name="description" rows="3">\*\*A\*\* &amp; &lt;b&gt;<\/textarea>/,
  );
  // Profile description + link editor + add-link form.
  assert.equal(html.match(/name="description"/g)?.length, 3);
});

test('the hover-card image icon plate is opaque for white brand marks', () => {
  const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
  // A translucent wash leaves white Simple Icons invisible on the white card;
  // the plate must be an opaque mid-tone.
  assert.match(css, /img\.link-hover-icon\s*\{[^}]*background:\s*#7f7f7f/);
});

test('renderAdminPage keeps the link editor cards visible (admin .link-card)', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
  });
  assert.match(html, /<details class="link-card" data-id="1">/);
  assert.match(html, /class="link-title">GitHub<\/span>/);
});

test('the public stylesheet does not reuse the admin .link-card class', () => {
  const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
  // The admin loads this stylesheet too; a bare .link-card rule would hide its
  // <details class="link-card"> editors. Public hover-card classes are namespaced.
  assert.doesNotMatch(css, /\.link-card\b/);
});

test('renderAdminPage includes the identity section', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    entity: {
      alternateName: 'Zaph',
      jobTitle: 'Cloud Architect',
      worksFor: 'Rockstars',
      alumniOf: ['TU Delft'],
      knowsAbout: ['Cloud'],
      email: 'me@example.com',
      telephone: '',
    },
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
  });
  assert.match(html, /<a class="admin-nav-link" href="#identity">Identity<\/a>/);
  assert.match(html, /action="\/admin\/identity"/);
  assert.match(html, /name="jobTitle"/);
  assert.match(html, /name="alumniOf"/);
  assert.match(html, /name="knowsAbout"/);
  assert.match(html, /name="telephone"/);
  assert.match(html, /value="Cloud Architect"/);
});

test('renderAdminPage includes the favicon, background, and drag-reorder controls', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme: {
      ...theme,
      faviconPath: '/assets/uploads/fav.png',
      backgroundImageDark: { ...noBackground, imagePath: '/assets/uploads/dark.webp' },
    },
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
  });
  assert.match(html, /action="\/admin\/favicon"/);
  assert.match(html, /action="\/admin\/favicon\/remove"/);
  assert.match(html, /action="\/admin\/background"/);
  assert.match(html, /action="\/admin\/background\/options"/);
  assert.match(html, /name="backgroundSize"/);
  assert.match(html, /name="backgroundPosition"/);
  assert.match(html, /name="backgroundAttachment"/);
  assert.match(html, /class="link-list" data-reorder-url="\/admin\/links\/reorder"/);
  assert.match(html, /class="drag-handle"/);
  assert.match(html, /data-id="1"/);
});

test('renderProfilePage links the avatar to a QR modal for the page URL', () => {
  const html = renderProfilePage({ profile, links: [], theme, baseUrl: 'https://example.com' });
  assert.match(
    html,
    /<a class="avatar-link" href="#qr" data-qr-open aria-haspopup="dialog" aria-label="Show QR code for this page">/,
  );
  assert.match(html, /<div id="qr" class="qr-modal" role="dialog" aria-modal="true" aria-label="Share this page">/);
  assert.match(html, /class="qr-code-svg"/);
  assert.match(html, /aria-label="QR code linking to https:\/\/example\.com\/"/);
  assert.match(html, /<p class="qr-url">example\.com<\/p>/);
  assert.match(
    html,
    /<p class="qr-cta"><a href="https:\/\/github\.com\/niels-emmer\/profile-page" target="_blank" rel="noopener noreferrer">Get your own profile page<\/a><\/p>/,
  );
  assert.match(html, /<script src="\/assets\/js\/qr\.js" defer><\/script>/);
});

test('the QR modal shows the URL without its scheme', () => {
  const html = renderProfilePage({ profile, links: [], theme, baseUrl: 'http://localhost:3000' });
  assert.match(html, /<p class="qr-url">localhost:3000<\/p>/);
  assert.doesNotMatch(html, /class="qr-url">https?:\/\//);
});

test('renderProfilePage omits the QR feature when the URL cannot be encoded', () => {
  const html = renderProfilePage({
    profile,
    links: [],
    theme,
    baseUrl: 'https://' + 'a'.repeat(3000),
  });
  assert.doesNotMatch(html, /qr-modal/);
  assert.doesNotMatch(html, /data-qr-open/);
  assert.match(html, /<img alt="avatar" id="avatar" class="rounded-avatar fadein u-photo"/);
});

test('renderProfilePage links the OpenPGP key only when one is set', () => {
  const withKey = renderProfilePage({
    profile,
    links: [link],
    theme,
    hasPgpKey: true,
    baseUrl: 'https://example.com',
  });
  assert.match(
    withKey,
    /<link rel="alternate" type="application\/pgp-keys" href="\/pgp\.asc">/,
  );
  const without = renderProfilePage({ profile, links: [link], theme, baseUrl: 'https://example.com' });
  assert.doesNotMatch(without, /pgp\.asc/);
});

test('renderLlmsTxt lists the OpenPGP key only when one is set', () => {
  const withKey = renderLlmsTxt(profile, [link], 'https://example.com', undefined, true);
  assert.match(withKey, /- OpenPGP key: https:\/\/example\.com\/pgp\.asc/);
  const without = renderLlmsTxt(profile, [link], 'https://example.com');
  assert.doesNotMatch(without, /pgp\.asc/);
});

test('renderAdminPage includes the OpenPGP key section', () => {
  const html = renderAdminPage({
    profile,
    links: [link],
    theme,
    pgpKey: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nfake\n-----END PGP PUBLIC KEY BLOCK-----\n',
    pgpWkd: [
      {
        email: 'me@example.com',
        hash: 'iy9q119eutrkn8s1mk4r39qejnbu3n5q',
        domain: 'example.com',
      },
    ],
    csrfToken: 'token-123',
    saved: false,
    passwordManagedByEnv: false,
    baseUrl: 'https://example.com',
  });
  assert.match(html, /<a class="admin-nav-link" href="#pgp">OpenPGP<\/a>/);
  assert.match(html, /action="\/admin\/pgp"/);
  assert.match(html, /name="pgpKey"/);
  assert.match(html, /https:\/\/example\.com\/pgp\.asc/);
  assert.match(html, /\.well-known\/openpgpkey\/hu\/iy9q119eutrkn8s1mk4r39qejnbu3n5q/);
});
