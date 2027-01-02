import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { deleteLink, ensureSeeded, getAuth, getEntity, getLinkSettings, getPgpKey, getProfile, getTheme, listLinks, openDatabase, savePgpKey } from '../src/db.ts';
import { ensureAuth, verifyPassword } from '../src/auth.ts';
import { loadConfig } from '../src/config.ts';
import { createTar, readTar } from '../src/tar.ts';
import { MAX_UPLOAD_BYTES } from '../src/upload.ts';
import { wkdHashForEmail } from '../src/pgp.ts';
import { FORM_HEADERS, armorBlock, cookieHeader, cookiesFrom, formBody, login, makeTestApp, makeTestPublicKey } from './helpers.ts';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050001a5f645400000000049454e44ae426082',
  'hex',
);

test('GET /health returns ok', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const res = await ctx.app.request('/health');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
});

test('a fresh database is seeded with the default demo profile', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  assert.equal(getProfile(ctx.db).name, 'Alex Rivera');
  assert.equal(listLinks(ctx.db).length, 6);

  const res = await ctx.app.request('/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Alex Rivera/);
  assert.match(html, /default-avatar\.svg/);
  assert.match(html, /\/assets\/icons\/github\.svg/);
});

test('seeding is idempotent and preserves later edits', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  ensureSeeded(ctx.db);
  assert.equal(listLinks(ctx.db).length, 6);

  // Simulate the user deleting every link: a restart must not re-add them.
  for (const link of listLinks(ctx.db)) deleteLink(ctx.db, link.id);
  ensureSeeded(ctx.db);
  assert.equal(listLinks(ctx.db).length, 0);
});

test('crawler files are served with the right content types', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const robots = await ctx.app.request('/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get('content-type') ?? '', /text\/plain/);
  assert.match(await robots.text(), /Sitemap: .*\/sitemap\.xml/);

  const sitemap = await ctx.app.request('/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type') ?? '', /application\/xml/);
  assert.match(await sitemap.text(), /<loc>.*<\/loc>/);

  const llms = await ctx.app.request('/llms.txt');
  assert.equal(llms.status, 200);
  assert.match(llms.headers.get('content-type') ?? '', /text\/plain/);
  assert.match(await llms.text(), /^# Alex Rivera/);
});

test('owner root files (site verification) are served from DATA_DIR/root', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const dir = join(ctx.config.dataDir, 'root');
  mkdirSync(dir, { recursive: true });
  const body = 'google-site-verification: googledbb15ec766251fa6.html\n';
  writeFileSync(join(dir, 'googledbb15ec766251fa6.html'), body);
  writeFileSync(join(dir, 'BingSiteAuth.xml'), '<users/>');

  const html = await ctx.app.request('/googledbb15ec766251fa6.html');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(await html.text(), body);

  const xml = await ctx.app.request('/BingSiteAuth.xml');
  assert.equal(xml.status, 200);
  assert.match(xml.headers.get('content-type') ?? '', /application\/xml/);
});

test('root file serving rejects missing files, unknown types, and traversal', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  assert.equal((await ctx.app.request('/missing.html')).status, 404);
  assert.equal((await ctx.app.request('/package.json')).status, 404);
  assert.equal((await ctx.app.request('/..%2f..%2fpackage.json')).status, 404);
});

test('contact endpoints serve a vCard, JSON, and WebFinger', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const vcf = await ctx.app.request('/contact.vcf');
  assert.equal(vcf.status, 200);
  assert.match(vcf.headers.get('content-type') ?? '', /text\/vcard/);
  assert.match(vcf.headers.get('content-disposition') ?? '', /attachment; filename="alex-rivera\.vcf"/);
  const vcfBody = await vcf.text();
  assert.match(vcfBody, /BEGIN:VCARD/);
  assert.match(vcfBody, /FN:Alex Rivera/);

  const json = await ctx.app.request('/contact.json');
  assert.equal(json.status, 200);
  assert.match(json.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(json.headers.get('access-control-allow-origin'), '*');
  assert.equal((JSON.parse(await json.text()) as { name: string }).name, 'Alex Rivera');

  const wf = await ctx.app.request('/.well-known/webfinger?resource=acct:me@localhost');
  assert.equal(wf.status, 200);
  assert.match(wf.headers.get('content-type') ?? '', /application\/jrd\+json/);
  assert.equal((JSON.parse(await wf.text()) as { subject: string }).subject, 'acct:me@localhost');

  const unknown = await ctx.app.request('/.well-known/webfinger?resource=acct:someone@else.com');
  assert.equal(unknown.status, 404);

  const missing = await ctx.app.request('/.well-known/webfinger');
  assert.equal(missing.status, 400);
});

test('forwarded-host headers cannot poison the base URL', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const spoofed = await ctx.app.request('/contact.json', {
    headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
  });
  const data = JSON.parse(await spoofed.text()) as { url: string };
  assert.ok(data.url.includes('localhost'), `unexpected url: ${data.url}`);
  assert.ok(!data.url.includes('evil.example'));

  const path = await ctx.app.request('/', { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(await path.text(), /rel="canonical" href="https:\/\/localhost\//);

  const fixed = makeTestApp({ baseUrl: 'https://real.example' });
  t.after(() => fixed.cleanup());
  const other = await fixed.app.request('/contact.json', {
    headers: { 'x-forwarded-host': 'evil.example' },
  });
  assert.match(
    (JSON.parse(await other.text()) as { url: string }).url,
    /^https:\/\/real\.example\//,
  );
});

test('auth routes are never cached', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const requests: Array<[string, string, RequestInit?]> = [
    ['GET', '/login'],
    ['GET', '/login/totp'],
    ['POST', '/login/passkey/options', { method: 'POST', headers: FORM_HEADERS, body: 'csrf=x' }],
  ];
  for (const [method, path, init] of requests) {
    const res = await ctx.app.request(path, init);
    assert.equal(res.headers.get('cache-control'), 'no-store', `${method} ${path}`);
  }
});

test('the homepage advertises the contact representations via Link headers', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const res = await ctx.app.request('/');
  const link = res.headers.get('link') ?? '';
  assert.match(link, /<\/contact\.vcf>; rel="alternate"; type="text\/vcard"/);
  assert.match(link, /<\/contact\.json>; rel="alternate"; type="application\/json"/);
});

test('security headers are set on every response', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const res = await ctx.app.request('/');
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('HSTS is only sent when secure cookies are enabled', async (t) => {
  const insecure = makeTestApp({ secureCookies: false });
  const secure = makeTestApp({ secureCookies: true });
  t.after(() => {
    insecure.cleanup();
    secure.cleanup();
  });
  assert.equal((await insecure.app.request('/')).headers.get('strict-transport-security'), null);
  assert.match(
    (await secure.app.request('/')).headers.get('strict-transport-security') ?? '',
    /max-age=31536000/,
  );
});

test('GET /admin redirects to /login when unauthenticated', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const res = await ctx.app.request('/admin');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
});

test('login rejects a bad CSRF token, a wrong password, then accepts the right one', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const page = await ctx.app.request('/login');
  const jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';
  assert.ok(csrf.length > 0);

  const badCsrf = await ctx.app.request('/login', {
    method: 'POST',
    headers: { cookie: cookieHeader(jar), ...FORM_HEADERS },
    body: formBody({ csrf: 'not-the-token', password: 'test-password' }),
  });
  assert.equal(badCsrf.status, 403);

  const wrong = await ctx.app.request('/login', {
    method: 'POST',
    headers: { cookie: cookieHeader(jar), ...FORM_HEADERS },
    body: formBody({ csrf, password: 'nope' }),
  });
  assert.equal(wrong.status, 401);

  const ok = await ctx.app.request('/login', {
    method: 'POST',
    headers: { cookie: cookieHeader(jar), ...FORM_HEADERS },
    body: formBody({ csrf, password: 'test-password' }),
  });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), '/admin');
  const session = cookiesFrom(ok)['session'] ?? '';
  assert.ok(session.length > 0);

  const admin = await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } });
  assert.equal(admin.status, 200);
});

test('admin POSTs reject a missing CSRF token', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const res = await ctx.app.request('/admin/profile', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf: 'wrong', name: 'x' }),
  });
  assert.equal(res.status, 403);
});

test('text form routes reject an oversized body before parsing it', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);

  const admin = await ctx.app.request('/admin/profile', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf, name: 'x'.repeat(70 * 1024) }),
  });
  assert.equal(admin.status, 413);

  const logout = await ctx.app.request('/logout', {
    method: 'POST',
    headers: FORM_HEADERS,
    body: `csrf=x&pad=${'a'.repeat(70 * 1024)}`,
  });
  assert.equal(logout.status, 413);
});

test('admin theme ignores non-hex text colours', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const before = getTheme(ctx.db);

  const res = await ctx.app.request('/admin/theme', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({
      csrf,
      defaultMode: 'dark',
      textDark: 'red; background: url(https://evil.example)',
      textLight: '#abcdef',
      accentColor: '#0085ff',
    }),
  });
  assert.equal(res.status, 302);

  const theme = getTheme(ctx.db);
  assert.equal(theme.textDark, before.textDark);
  assert.equal(theme.textLight, '#abcdef');
  assert.equal(theme.defaultMode, 'dark');
});

test('admin can edit the profile and it appears on the public page', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/profile', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      name: 'Route Test',
      tagline: 'Tagline',
      description: 'Description',
      backgroundDark: '#111111',
      backgroundLight: '#ffffff',
      textDark: '#ffffff',
      textLight: '#222222',
      accentColor: '#0085ff',
      faviconPath: '/assets/favicon.png',
    }),
  });
  assert.equal(res.status, 302);

  const html = await (await ctx.app.request('/')).text();
  assert.match(html, /Route Test/);
  assert.match(html, /Tagline/);
});

test('admin can set identity facts that appear in the structured data', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/identity', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      alternateName: 'Zaph',
      jobTitle: 'Cloud Architect',
      worksFor: 'Rockstars',
      alumniOf: 'TU Delft\nUniversity of Amsterdam',
      knowsAbout: 'Cloud\nPlatform engineering',
      email: 'me@example.com',
      telephone: '+31 6 1234',
    }),
  });
  assert.equal(res.status, 302);

  const entity = getEntity(ctx.db);
  assert.equal(entity.jobTitle, 'Cloud Architect');
  assert.deepEqual(entity.alumniOf, ['TU Delft', 'University of Amsterdam']);
  assert.deepEqual(entity.knowsAbout, ['Cloud', 'Platform engineering']);

  const html = await (await ctx.app.request('/')).text();
  const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)?.[1] ?? '';
  const person = (JSON.parse(json) as { mainEntity: { jobTitle: string } }).mainEntity;
  assert.equal(person.jobTitle, 'Cloud Architect');
});

test('the identity form rejects an invalid contact email', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/identity', {
    method: 'POST',
    headers,
    body: formBody({ csrf, email: 'not-an-email' }),
  });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') ?? '', /error=/);
  assert.equal(getEntity(ctx.db).email, '');
});

test('admin can set the default theme and enable the visitor switcher', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/theme', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      defaultMode: 'dark',
      visitorToggle: 'on',
      textDark: '#ffffff',
      textLight: '#222222',
      accentColor: '#0085ff',
    }),
  });
  assert.equal(res.status, 302);

  const theme = getTheme(ctx.db);
  assert.equal(theme.defaultMode, 'dark');
  assert.equal(theme.visitorToggle, true);

  const html = await (await ctx.app.request('/')).text();
  assert.match(html, /<html lang="en" data-theme="dark" data-theme-toggle="on">/);
  assert.match(html, /data-theme-switcher/);
});

test('admin theme route rejects an invalid mode and preserves the current one', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/theme', {
    method: 'POST',
    headers,
    body: formBody({ csrf, defaultMode: 'neon', accentColor: '#0085ff' }),
  });
  assert.equal(res.status, 302);
  assert.equal(getTheme(ctx.db).defaultMode, 'system');
  assert.equal(getTheme(ctx.db).visitorToggle, false);
});

test('admin can add, edit, reorder, and delete links', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const add = async (text: string, url: string) =>
    ctx.app.request('/admin/links', {
      method: 'POST',
      headers,
      body: formBody({
        csrf,
        text,
        url,
        iconType: 'fa',
        iconValue: 'fa-link',
        textColor: '#ffffff',
        colorMode: 'solid',
        colorFrom: '#0085ff',
        colorTo: '#0085ff',
      }),
    });

  assert.equal((await add('One', 'https://one.example')).status, 302);
  assert.equal((await add('Two', 'https://two.example')).status, 302);

  const links = listLinks(ctx.db);
  assert.equal(links.length, 2);
  const [first, second] = links;
  assert.ok(first !== undefined && second !== undefined);

  const edit = await ctx.app.request('/admin/links', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      id: String(first.id),
      text: 'One edited',
      url: 'https://one.example/edited',
      iconType: 'fa',
      iconValue: 'fa-link',
      textColor: '#ffffff',
      colorMode: 'solid',
      colorFrom: '#0085ff',
      colorTo: '#0085ff',
    }),
  });
  assert.equal(edit.status, 302);
  assert.equal(listLinks(ctx.db).find((l) => l.id === first.id)?.text, 'One edited');

  const reorder = await ctx.app.request('/admin/links/reorder', {
    method: 'POST',
    headers,
    body: formBody({ csrf, order: `${second.id},${first.id}` }),
  });
  assert.equal(reorder.status, 302);
  assert.equal(listLinks(ctx.db)[0]?.id, second.id);

  const remove = await ctx.app.request(`/admin/links/${second.id}/delete`, {
    method: 'POST',
    headers,
    body: formBody({ csrf }),
  });
  assert.equal(remove.status, 302);
  assert.equal(listLinks(ctx.db).length, 1);
});

test('openDatabase adds the description column to an older links table', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pp-migrate-'));
  try {
    const config = loadConfig({ DATA_DIR: dir, ADMIN_PASSWORD: 'x' });

    // A database created before link descriptions existed.
    const old = new DatabaseSync(config.dbPath);
    old.exec(
      `CREATE TABLE links (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         position INTEGER NOT NULL DEFAULT 0,
         text TEXT NOT NULL DEFAULT '',
         url TEXT NOT NULL DEFAULT '',
         new_window INTEGER NOT NULL DEFAULT 1,
         icon_type TEXT NOT NULL DEFAULT 'fa',
         icon_value TEXT NOT NULL DEFAULT '',
         icon_color TEXT,
         text_color TEXT NOT NULL DEFAULT '#ffffff',
         color_mode TEXT NOT NULL DEFAULT 'solid',
         color_from TEXT NOT NULL DEFAULT '#0085ff',
         color_to TEXT NOT NULL DEFAULT '#0085ff',
         border_color TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         updated_at TEXT NOT NULL DEFAULT (datetime('now'))
       )`,
    );
    old.exec("INSERT INTO links (text, url) VALUES ('Old', 'https://old.example')");
    old.close();

    const db = openDatabase(config);
    assert.equal(listLinks(db)[0]?.description, '');
    assert.equal(listLinks(db)[0]?.shortlink, null);
    db.close();

    // A second open must not try to add the column again.
    const again = openDatabase(config);
    assert.equal(listLinks(again)[0]?.description, '');
    assert.equal(listLinks(again)[0]?.shortlink, null);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin can toggle the global link options and the public page follows', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const before = await (await ctx.app.request('/')).text();
  assert.match(before, /class="[^"]*link-hover-item"/);
  assert.match(before, /class="button button-hover icon-hover"[^>]*target="_blank"/);

  const admin = await (await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } })).text();
  assert.match(admin, /action="\/admin\/links\/options"/);
  assert.match(admin, /<input type="checkbox" name="showHoverInfo" checked>/);
  assert.match(admin, /<input type="checkbox" name="openInNewWindow" checked>/);
  assert.doesNotMatch(admin, /name="newWindow"/);

  // Both off: no hover card and no target=_blank anywhere on the public page.
  const off = await ctx.app.request('/admin/links/options', {
    method: 'POST',
    headers,
    body: formBody({ csrf }),
  });
  assert.equal(off.status, 302);
  assert.equal(off.headers.get('location'), '/admin?ok=1#links');
  assert.deepEqual(getLinkSettings(ctx.db), { showHoverInfo: false, openInNewWindow: false });
  const hidden = await (await ctx.app.request('/')).text();
  assert.doesNotMatch(hidden, /link-hover/);
  assert.doesNotMatch(hidden, /class="button button-hover icon-hover"[^>]*target="_blank"/);

  // Both on again.
  const on = await ctx.app.request('/admin/links/options', {
    method: 'POST',
    headers,
    body: formBody({ csrf, showHoverInfo: 'on', openInNewWindow: 'on' }),
  });
  assert.equal(on.status, 302);
  assert.deepEqual(getLinkSettings(ctx.db), { showHoverInfo: true, openInNewWindow: true });
  const shown = await (await ctx.app.request('/')).text();
  assert.match(shown, /class="[^"]*link-hover-item"/);
  assert.match(shown, /class="button button-hover icon-hover"[^>]*target="_blank"/);
});

test('admin can save a link description and update it later', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const create = await ctx.app.request('/admin/links', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      text: 'Docs',
      url: 'https://docs.example',
      description: '**Bold**\r\n- one',
      iconType: 'fa',
      iconValue: 'fa-link',
    }),
  });
  assert.equal(create.status, 302);
  const [link] = listLinks(ctx.db);
  assert.equal(link?.description, '**Bold**\n- one');

  const update = await ctx.app.request('/admin/links', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      id: String(link?.id),
      text: 'Docs',
      url: 'https://docs.example',
      description: 'Changed',
      iconType: 'fa',
      iconValue: 'fa-link',
    }),
  });
  assert.equal(update.status, 302);
  assert.equal(listLinks(ctx.db)[0]?.description, 'Changed');
});

test('admin rejects non-http(s) link URLs', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const res = await ctx.app.request('/admin/links', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf, text: 'Bad', url: 'javascript:alert(1)' }),
  });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') ?? '', /error=/);
  assert.equal(listLinks(ctx.db).length, 0);
});

test('short links redirect, normalise, and are freed when edited or cleared', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };
  const save = (fields: Record<string, string>) =>
    ctx.app.request('/admin/links', {
      method: 'POST',
      headers,
      body: formBody({ csrf, iconType: 'fa', iconValue: 'fa-link', ...fields }),
    });

  const created = await save({
    text: 'Matrix',
    url: 'https://matrix.to/#/@me:example.com',
    shortlink: ' Matrix ',
  });
  assert.equal(created.status, 302);
  const link = listLinks(ctx.db)[0];
  assert.ok(link !== undefined);
  assert.equal(link.shortlink, 'matrix');

  const redirect = await ctx.app.request('/matrix');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://matrix.to/#/@me:example.com');
  assert.equal(redirect.headers.get('cache-control'), 'no-store');

  // A slug that belongs to no link is a normal 404, and real routes still win.
  assert.equal((await ctx.app.request('/unknown')).status, 404);
  assert.equal((await ctx.app.request('/health')).status, 200);

  // Editing the slug frees the old one.
  const edit = await save({
    id: String(link.id),
    text: 'Matrix',
    url: 'https://matrix.to/#/@me:example.com',
    shortlink: 'chat',
  });
  assert.equal(edit.status, 302);
  assert.equal(listLinks(ctx.db)[0]?.shortlink, 'chat');
  assert.equal((await ctx.app.request('/matrix')).status, 404);
  assert.equal((await ctx.app.request('/chat')).status, 302);

  // Clearing it frees the slug too.
  const clear = await save({
    id: String(link.id),
    text: 'Matrix',
    url: 'https://matrix.to/#/@me:example.com',
    shortlink: '',
  });
  assert.equal(clear.status, 302);
  assert.equal(listLinks(ctx.db)[0]?.shortlink, null);
  assert.equal((await ctx.app.request('/chat')).status, 404);

  // Deleting the link frees its slug as well.
  await save({ text: 'Signal', url: 'https://signal.me/#x', shortlink: 'signal' });
  const signal = listLinks(ctx.db).find((candidate) => candidate.shortlink === 'signal');
  assert.ok(signal !== undefined);
  const remove = await ctx.app.request(`/admin/links/${signal.id}/delete`, {
    method: 'POST',
    headers,
    body: formBody({ csrf }),
  });
  assert.equal(remove.status, 302);
  assert.equal((await ctx.app.request('/signal')).status, 404);
});

test('short links must be unique and cannot shadow app routes', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };
  const save = (fields: Record<string, string>) =>
    ctx.app.request('/admin/links', {
      method: 'POST',
      headers,
      body: formBody({ csrf, iconType: 'fa', iconValue: 'fa-link', ...fields }),
    });

  assert.equal(
    (await save({ text: 'One', url: 'https://one.example', shortlink: 'one' })).status,
    302,
  );

  // Case-insensitive duplicate.
  const duplicate = await save({ text: 'Two', url: 'https://two.example', shortlink: 'ONE' });
  assert.match(duplicate.headers.get('location') ?? '', /error=/);
  assert.equal(listLinks(ctx.db).length, 1);

  // Reserved paths and invalid formats are rejected without creating a link.
  for (const bad of ['admin', 'login', 'logout', 'health', 'assets', 'pgp', 'Bad Slug', 'two_words', '-lead', 'a'.repeat(33)]) {
    const res = await save({ text: 'Bad', url: 'https://bad.example', shortlink: bad });
    assert.equal(res.status, 302, bad);
    assert.match(res.headers.get('location') ?? '', /error=/, bad);
  }
  assert.equal(listLinks(ctx.db).length, 1);

  // Updating a link onto another link's slug is rejected; nothing changes.
  await save({ text: 'Two', url: 'https://two.example' });
  const second = listLinks(ctx.db).find((candidate) => candidate.text === 'Two');
  assert.ok(second !== undefined);
  const clash = await save({
    id: String(second.id),
    text: 'Two',
    url: 'https://two.example',
    shortlink: 'one',
  });
  assert.match(clash.headers.get('location') ?? '', /error=/);
  assert.equal(listLinks(ctx.db).find((candidate) => candidate.id === second.id)?.shortlink, null);
  assert.equal(listLinks(ctx.db).find((candidate) => candidate.text === 'One')?.shortlink, 'one');
});

test('the short-link check endpoint reports availability', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };
  const check = (query: string) =>
    ctx.app.request(`/admin/shortlink/check?${query}`, { headers: { cookie: `session=${session}` } });

  // The check is behind the admin guard.
  assert.equal((await ctx.app.request('/admin/shortlink/check?slug=one')).status, 302);

  const free = await check('slug=Matrix');
  assert.deepEqual(await free.json(), { slug: 'matrix', available: true });

  assert.equal(
    (
      await ctx.app.request('/admin/links', {
        method: 'POST',
        headers,
        body: formBody({
          csrf,
          text: 'One',
          url: 'https://one.example',
          shortlink: 'one',
          iconType: 'fa',
          iconValue: 'fa-link',
        }),
      })
    ).status,
    302,
  );
  const link = listLinks(ctx.db)[0];
  assert.ok(link !== undefined);

  const taken = await check('slug=one');
  assert.deepEqual(await taken.json(), {
    slug: 'one',
    available: false,
    error: 'That short link is already in use.',
  });

  const own = await check(`slug=one&id=${link.id}`);
  assert.deepEqual(await own.json(), { slug: 'one', available: true });

  const reserved = await check('slug=admin');
  assert.deepEqual(await reserved.json(), {
    slug: 'admin',
    available: false,
    error: 'That short link is reserved.',
  });
});

test('logout clears the session', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const res = await ctx.app.request('/logout', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf }),
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
  assert.match(res.headers.getSetCookie().join(';'), /session=;/);

  // Signing out rotates the signing secret, so the old token cannot be replayed.
  const replayed = await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } });
  assert.equal(replayed.status, 302);
  assert.equal(replayed.headers.get('location'), '/login');
});

test('an unauthenticated logout does not invalidate the admin session', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);

  const page = await ctx.app.request('/login');
  const visitorCsrf = cookiesFrom(page)['csrf'] ?? '';
  const res = await ctx.app.request('/logout', {
    method: 'POST',
    headers: { cookie: `csrf=${visitorCsrf}`, ...FORM_HEADERS },
    body: formBody({ csrf: visitorCsrf }),
  });
  assert.equal(res.status, 302);

  const admin = await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } });
  assert.equal(admin.status, 200);
  assert.ok(csrf.length > 0);
});

test('login rate limit trips after five failures for the same client', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const page = await ctx.app.request('/login');
  const jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';
  const headers = {
    cookie: cookieHeader(jar),
    'x-forwarded-for': '203.0.113.7',
    ...FORM_HEADERS,
  };

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await ctx.app.request('/login', {
      method: 'POST',
      headers,
      body: formBody({ csrf, password: 'wrong' }),
    });
    assert.equal(res.status, 401, `attempt ${attempt}`);
  }
  const blocked = await ctx.app.request('/login', {
    method: 'POST',
    headers,
    body: formBody({ csrf, password: 'test-password' }),
  });
  assert.equal(blocked.status, 429);
});

test('concurrent login attempts cannot bypass the rate limit', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const page = await ctx.app.request('/login');
  const jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';
  const headers = {
    cookie: cookieHeader(jar),
    'x-forwarded-for': '203.0.113.8',
    ...FORM_HEADERS,
  };
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      ctx.app.request('/login', {
        method: 'POST',
        headers,
        body: formBody({ csrf, password: 'wrong' }),
      }),
    ),
  );
  const statuses = responses.map((response) => response.status);
  assert.equal(statuses.filter((status) => status === 401).length, 5);
  assert.equal(statuses.filter((status) => status === 429).length, 5);
});

test('a crafted multibyte session cookie is rejected without a 500', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const signature = '%F0%9F%98%80'.repeat(32);
  const res = await ctx.app.request('/admin', {
    headers: { cookie: `session=9999999999999.${signature}` },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
});

test('uploaded asset paths reject traversal', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  for (const path of [
    '/assets/uploads/../../etc/passwd',
    '/assets/uploads/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    '/assets/uploads/..%5c..%5cetc%5cpasswd',
  ]) {
    const res = await ctx.app.request(path);
    assert.equal(res.status, 404, path);
  }
});

test('bundled assets are served', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const res = await ctx.app.request('/assets/css/style.css');
  assert.equal(res.status, 200);
});

test('logout rejects a missing CSRF token', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const res = await ctx.app.request('/logout', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf: 'wrong' }),
  });
  assert.equal(res.status, 403);
});

test('admin can change the password and old sessions are invalidated', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'test-password',
      newPassword: 'new-password-123',
      confirmPassword: 'new-password-123',
    }),
  });
  assert.equal(res.status, 302);

  // The stored hash now verifies against the new password only.
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('new-password-123', record.passwordHash, record.passwordSalt));
  assert.ok(!verifyPassword('test-password', record.passwordHash, record.passwordSalt));

  // The old session is dead.
  const oldAdmin = await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } });
  assert.equal(oldAdmin.status, 302);
  assert.equal(oldAdmin.headers.get('location'), '/login');

  // The response re-issued a session that works.
  const newSession = cookiesFrom(res)['session'] ?? '';
  assert.ok(newSession.length > 0);
  const newAdmin = await ctx.app.request('/admin', { headers: { cookie: `session=${newSession}` } });
  assert.equal(newAdmin.status, 200);

  // The new password logs in.
  const relogin = await login(ctx.app, 'new-password-123');
  assert.equal(relogin.response.status, 302);
});

test('admin password change rejects a wrong current password', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'wrong',
      newPassword: 'new-password-123',
      confirmPassword: 'new-password-123',
    }),
  });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') ?? '', /error=/);
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('test-password', record.passwordHash, record.passwordSalt));
});

test('admin password change rejects a short or mismatched new password', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const short = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'test-password',
      newPassword: 'short',
      confirmPassword: 'short',
    }),
  });
  assert.equal(short.status, 302);
  assert.match(short.headers.get('location') ?? '', /error=/);

  const mismatch = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'test-password',
      newPassword: 'new-password-123',
      confirmPassword: 'different-123',
    }),
  });
  assert.equal(mismatch.status, 302);
  assert.match(mismatch.headers.get('location') ?? '', /error=/);

  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('test-password', record.passwordHash, record.passwordSalt));
});

test('ADMIN_PASSWORD wins over a UI password change on restart', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const res = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'test-password',
      newPassword: 'ui-changed-123',
      confirmPassword: 'ui-changed-123',
    }),
  });
  assert.equal(res.status, 302);
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('ui-changed-123', record.passwordHash, record.passwordSalt));

  // Simulate a restart: ensureAuth re-derives the env password.
  ensureAuth(ctx.db, ctx.config);
  const after = getAuth(ctx.db);
  assert.ok(after !== undefined);
  assert.ok(verifyPassword('test-password', after.passwordHash, after.passwordSalt));
  assert.ok(!verifyPassword('ui-changed-123', after.passwordHash, after.passwordSalt));
});

test('password change rate limit trips after repeated wrong attempts', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = {
    cookie: `session=${session}; csrf=${csrf}`,
    'x-forwarded-for': '203.0.113.9',
    ...FORM_HEADERS,
  };

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const res = await ctx.app.request('/admin/password', {
      method: 'POST',
      headers,
      body: formBody({
        csrf,
        currentPassword: 'wrong',
        newPassword: 'new-password-123',
        confirmPassword: 'new-password-123',
      }),
    });
    assert.equal(res.status, 302, `attempt ${attempt}`);
  }
  const blocked = await ctx.app.request('/admin/password', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      currentPassword: 'test-password',
      newPassword: 'new-password-123',
      confirmPassword: 'new-password-123',
    }),
  });
  assert.equal(blocked.status, 302);
  assert.match(blocked.headers.get('location') ?? '', /Too%20many%20attempts/);
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('test-password', record.passwordHash, record.passwordSalt));
});

test('first run without ADMIN_PASSWORD generates a random bootstrap password', async (t) => {
  const ctx = makeTestApp({ noEnvPassword: true });
  t.after(() => ctx.cleanup());
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.equal(record.mustChangePassword, true);
  const password = ctx.bootstrapPassword ?? '';
  assert.ok(password.length >= 16, 'expected a random bootstrap password');
  assert.ok(verifyPassword(password, record.passwordHash, record.passwordSalt));
  assert.ok(!verifyPassword('changeme', record.passwordHash, record.passwordSalt));
});

test('login with the bootstrap password redirects /admin to set-password', async (t) => {
  const ctx = makeTestApp({ noEnvPassword: true });
  t.after(() => ctx.cleanup());
  const { session } = await login(ctx.app, ctx.bootstrapPassword ?? '');
  const admin = await ctx.app.request('/admin', { headers: { cookie: `session=${session}` } });
  assert.equal(admin.status, 302);
  assert.equal(admin.headers.get('location'), '/admin/set-password');
});

test('set-password flow forces a secure password before the admin is usable', async (t) => {
  const ctx = makeTestApp({ noEnvPassword: true });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app, ctx.bootstrapPassword ?? '');

  const page = await ctx.app.request('/admin/set-password', {
    headers: { cookie: `session=${session}` },
  });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Set your password/);

  const short = await ctx.app.request('/admin/set-password', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf, newPassword: 'short', confirmPassword: 'short' }),
  });
  assert.equal(short.status, 302);
  assert.match(short.headers.get('location') ?? '', /error=/);

  const ok = await ctx.app.request('/admin/set-password', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf, newPassword: 'my-secure-pass', confirmPassword: 'my-secure-pass' }),
  });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), '/admin?ok=1');
  const newSession = cookiesFrom(ok)['session'] ?? '';
  assert.ok(newSession.length > 0);

  const admin = await ctx.app.request('/admin', { headers: { cookie: `session=${newSession}` } });
  assert.equal(admin.status, 200);

  const relogin = await login(ctx.app, 'my-secure-pass');
  assert.equal(relogin.response.status, 302);
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(!verifyPassword(ctx.bootstrapPassword ?? '', record.passwordHash, record.passwordSalt));
  assert.equal(record.mustChangePassword, false);
});

test('set-password page redirects to /admin once the password is changed', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { session } = await login(ctx.app);
  const res = await ctx.app.request('/admin/set-password', {
    headers: { cookie: `session=${session}` },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin');
});

test('reset-password script resets the password and signs out sessions', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { execFileSync } = await import('node:child_process');
  execFileSync('node', ['src/reset-password.ts', 'reset-pass-123'], {
    env: { ...process.env, DATA_DIR: ctx.config.dataDir },
    cwd: process.cwd(),
  });
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.ok(verifyPassword('reset-pass-123', record.passwordHash, record.passwordSalt));
  assert.ok(!verifyPassword('test-password', record.passwordHash, record.passwordSalt));
});

test('concurrent password-change attempts cannot bypass the limiter', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = {
    cookie: `session=${session}; csrf=${csrf}`,
    'x-forwarded-for': '203.0.113.10',
    ...FORM_HEADERS,
  };
  const responses = await Promise.all(
    Array.from({ length: 20 }, () =>
      ctx.app.request('/admin/password', {
        method: 'POST',
        headers,
        body: formBody({
          csrf,
          currentPassword: 'wrong',
          newPassword: 'new-password-123',
          confirmPassword: 'new-password-123',
        }),
      }),
    ),
  );
  const blocked = responses.filter((response) =>
    (response.headers.get('location') ?? '').includes('Too%20many%20attempts'),
  );
  assert.equal(blocked.length, 10);
});

test('reset-password rejects the retired default password', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { execFileSync } = await import('node:child_process');
  assert.throws(() =>
    execFileSync('node', ['src/reset-password.ts', 'changeme'], {
      env: { ...process.env, DATA_DIR: ctx.config.dataDir },
      cwd: process.cwd(),
      stdio: 'pipe',
    }),
  );
});

test('reset-password without an argument generates a password and forces a change', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { execFileSync } = await import('node:child_process');
  const output = execFileSync('node', ['src/reset-password.ts'], {
    env: { ...process.env, DATA_DIR: ctx.config.dataDir },
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  const generated = /Generated admin password: (.+)/.exec(output)?.[1] ?? '';
  assert.ok(generated.length >= 16, `unexpected output: ${output}`);
  const record = getAuth(ctx.db);
  assert.ok(record !== undefined);
  assert.equal(record.mustChangePassword, true);
  assert.ok(verifyPassword(generated, record.passwordHash, record.passwordSalt));
});

test('admin can upload an avatar and it is served', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const form = new FormData();
  form.set('csrf', csrf);
  form.set('avatar', new File([PNG], 'avatar.png', { type: 'image/png' }));

  const res = await ctx.app.request('/admin/avatar', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}` },
    body: form,
  });
  assert.equal(res.status, 302);

  const avatarPath = getProfile(ctx.db).avatarPath;
  assert.ok(avatarPath !== null && avatarPath.startsWith('/assets/uploads/'));
  assert.equal((await ctx.app.request(avatarPath)).status, 200);
});

test('admin avatar upload rejects a non-image and an oversized file', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const notImage = new FormData();
  notImage.set('csrf', csrf);
  notImage.set('avatar', new File([Buffer.from('not an image')], 'x.png', { type: 'image/png' }));
  const rejected = await ctx.app.request('/admin/avatar', { method: 'POST', headers, body: notImage });
  assert.equal(rejected.status, 302);
  assert.match(rejected.headers.get('location') ?? '', /error=/);

  const oversized = new FormData();
  oversized.set('csrf', csrf);
  oversized.set('avatar', new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], 'big.png', { type: 'image/png' }));
  const tooBig = await ctx.app.request('/admin/avatar', { method: 'POST', headers, body: oversized });
  assert.equal(tooBig.status, 302);
  assert.match(tooBig.headers.get('location') ?? '', /error=/);

  assert.equal(getProfile(ctx.db).avatarPath, null);
});

test('admin can upload a preview image and it is used for og:image', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('ogimage', new File([PNG], 'preview.png', { type: 'image/png' }));
  const uploaded = await ctx.app.request('/admin/ogimage', { method: 'POST', headers, body: form });
  assert.equal(uploaded.status, 302);

  const ogPath = getTheme(ctx.db).ogImagePath;
  assert.ok(ogPath !== null && ogPath.startsWith('/assets/uploads/'));
  assert.equal((await ctx.app.request(ogPath)).status, 200);

  const html = await (await ctx.app.request('/')).text();
  assert.ok(html.includes(`og:image" content="http://localhost${ogPath}`));
  assert.ok(html.includes(`twitter:image" content="http://localhost${ogPath}`));
});

test('admin can remove the preview image and og:image falls back to the avatar', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('ogimage', new File([PNG], 'preview.png', { type: 'image/png' }));
  await ctx.app.request('/admin/ogimage', { method: 'POST', headers, body: form });
  const ogPath = getTheme(ctx.db).ogImagePath;
  assert.ok(ogPath !== null);

  const removed = await ctx.app.request('/admin/ogimage/remove', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({ csrf }),
  });
  assert.equal(removed.status, 302);
  assert.equal(getTheme(ctx.db).ogImagePath, null);
  assert.equal((await ctx.app.request(ogPath)).status, 404);

  const html = await (await ctx.app.request('/')).text();
  assert.ok(html.includes('og:image" content="http://localhost/assets/default-avatar.svg'));
});

test('admin preview image upload rejects a non-image', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('ogimage', new File([Buffer.from('not an image')], 'x.png', { type: 'image/png' }));
  const rejected = await ctx.app.request('/admin/ogimage', { method: 'POST', headers, body: form });
  assert.equal(rejected.status, 302);
  assert.match(rejected.headers.get('location') ?? '', /error=/);
  assert.equal(getTheme(ctx.db).ogImagePath, null);
});

test('admin can upload a link icon and gets the path back as JSON', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('icon', new File([PNG], 'icon.png', { type: 'image/png' }));
  const res = await ctx.app.request('/admin/icon', { method: 'POST', headers, body: form });
  assert.equal(res.status, 200);
  const data = JSON.parse(await res.text()) as { path: string };
  assert.ok(data.path.startsWith('/assets/uploads/'));
  assert.equal((await ctx.app.request(data.path)).status, 200);
});

test('admin icon upload rejects a non-image and a missing CSRF token', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const bad = new FormData();
  bad.set('csrf', csrf);
  bad.set('icon', new File([Buffer.from('not an image')], 'x.png', { type: 'image/png' }));
  const rejected = await ctx.app.request('/admin/icon', { method: 'POST', headers, body: bad });
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /error/);

  const noCsrf = new FormData();
  noCsrf.set('icon', new File([PNG], 'icon.png', { type: 'image/png' }));
  const forbidden = await ctx.app.request('/admin/icon', {
    method: 'POST',
    headers: { cookie: `session=${session}` },
    body: noCsrf,
  });
  assert.equal(forbidden.status, 403);
});

test('admin can upload and remove a favicon', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('favicon', new File([PNG], 'favicon.png', { type: 'image/png' }));
  const uploaded = await ctx.app.request('/admin/favicon', { method: 'POST', headers, body: form });
  assert.equal(uploaded.status, 302);

  const faviconPath = getTheme(ctx.db).faviconPath;
  assert.ok(faviconPath.startsWith('/assets/uploads/'));
  assert.equal((await ctx.app.request(faviconPath)).status, 200);

  const removed = await ctx.app.request('/admin/favicon/remove', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({ csrf }),
  });
  assert.equal(removed.status, 302);
  assert.equal(getTheme(ctx.db).faviconPath, '/assets/favicon.png');
  assert.equal((await ctx.app.request(faviconPath)).status, 404);
});

test('admin can upload, configure, and remove a per-theme background', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('theme', 'dark');
  form.set('background', new File([PNG], 'bg.png', { type: 'image/png' }));
  const uploaded = await ctx.app.request('/admin/background', { method: 'POST', headers, body: form });
  assert.equal(uploaded.status, 302);

  const dark = getTheme(ctx.db).backgroundImageDark;
  assert.ok(dark.imagePath !== null && dark.imagePath.startsWith('/assets/uploads/'));
  assert.equal(getTheme(ctx.db).backgroundImageLight.imagePath, null);

  const options = await ctx.app.request('/admin/background/options', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({
      csrf,
      theme: 'dark',
      backgroundSize: 'contain',
      backgroundPosition: 'bottom right',
      backgroundRepeat: 'on',
      backgroundAttachment: 'fixed',
      backgroundOpacity: '40',
      backgroundColorEnabled: 'on',
      backgroundColor: '#112233',
    }),
  });
  assert.equal(options.status, 302);
  const configured = getTheme(ctx.db).backgroundImageDark;
  assert.equal(configured.size, 'contain');
  assert.equal(configured.position, 'bottom right');
  assert.equal(configured.repeat, 'repeat');
  assert.equal(configured.attachment, 'fixed');
  assert.equal(configured.opacity, 40);
  assert.equal(configured.color, '#112233');

  const invalid = await ctx.app.request('/admin/background/options', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({ csrf, theme: 'dark', backgroundSize: 'nonsense', backgroundPosition: 'center', backgroundAttachment: 'scroll' }),
  });
  assert.equal(invalid.status, 302);
  assert.match(invalid.headers.get('location') ?? '', /error=/);
  assert.equal(getTheme(ctx.db).backgroundImageDark.size, 'contain');

  const removed = await ctx.app.request('/admin/background/remove', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({ csrf, theme: 'dark' }),
  });
  assert.equal(removed.status, 302);
  assert.equal(getTheme(ctx.db).backgroundImageDark.imagePath, null);
});

test('background colour and opacity are validated and can be cleared', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const save = (fields: Record<string, string>) =>
    ctx.app.request('/admin/background/options', {
      method: 'POST',
      headers,
      body: formBody({
        csrf,
        theme: 'light',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundAttachment: 'scroll',
        ...fields,
      }),
    });

  // An out-of-range opacity and a non-hex colour are rejected, keeping defaults.
  await save({ backgroundOpacity: '500', backgroundColorEnabled: 'on', backgroundColor: 'nope' });
  const rejected = getTheme(ctx.db).backgroundImageLight;
  assert.equal(rejected.opacity, 100);
  assert.equal(rejected.color, null);

  // A valid colour + opacity are stored.
  await save({ backgroundOpacity: '30', backgroundColorEnabled: 'on', backgroundColor: '#aabbcc' });
  assert.equal(getTheme(ctx.db).backgroundImageLight.color, '#aabbcc');
  assert.equal(getTheme(ctx.db).backgroundImageLight.opacity, 30);

  // Unchecking the box clears the colour.
  await save({ backgroundOpacity: '30', backgroundColor: '#aabbcc' });
  assert.equal(getTheme(ctx.db).backgroundImageLight.color, null);
});

test('saving the profile preserves the favicon and background settings', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const form = new FormData();
  form.set('csrf', csrf);
  form.set('theme', 'light');
  form.set('background', new File([PNG], 'bg.png', { type: 'image/png' }));
  await ctx.app.request('/admin/background', { method: 'POST', headers, body: form });
  const before = getTheme(ctx.db);

  const res = await ctx.app.request('/admin/profile', {
    method: 'POST',
    headers: { ...headers, ...FORM_HEADERS },
    body: formBody({ csrf, name: 'Kept', tagline: 'T', description: 'D', textDark: '#ffffff', textLight: '#222222', accentColor: '#0085ff' }),
  });
  assert.equal(res.status, 302);
  const after = getTheme(ctx.db);
  assert.equal(after.faviconPath, before.faviconPath);
  assert.equal(after.backgroundImageLight.imagePath, before.backgroundImageLight.imagePath);
  assert.equal(getProfile(ctx.db).name, 'Kept');
});

test('new admin image routes reject a missing CSRF token', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { session } = await login(ctx.app);
  for (const path of ['/admin/favicon', '/admin/favicon/remove', '/admin/background', '/admin/background/remove', '/admin/background/options', '/admin/links/options', '/admin/ogimage', '/admin/ogimage/remove', '/admin/password', '/admin/icon']) {
    const res = await ctx.app.request(path, {
      method: 'POST',
      headers: { cookie: `session=${session}`, ...FORM_HEADERS },
      body: formBody({ csrf: 'wrong' }),
    });
    assert.equal(res.status, 403, path);
  }
});

test('admin rejects a non-local image icon path', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const res = await ctx.app.request('/admin/links', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({
      csrf,
      text: 'Bad icon',
      url: 'https://example.com',
      iconType: 'image',
      iconValue: 'https://evil.example/i.png',
    }),
  });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') ?? '', /error=/);
  assert.equal(listLinks(ctx.db).length, 0);
});

test('GET /admin/backup returns a downloadable archive and requires auth', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());

  const anonymous = await ctx.app.request('/admin/backup');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/login');

  const { session } = await login(ctx.app);
  const res = await ctx.app.request('/admin/backup', { headers: { cookie: `session=${session}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename="profile-page-backup-/);
  const entries = readTar(gunzipSync(Buffer.from(await res.arrayBuffer())));
  assert.ok(entries.some((entry) => entry.name === 'seed.json'));
});

test('POST /admin/restore applies a backup and rejects an invalid one', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}` };

  const seed = {
    profile: { name: 'Restored Name', tagline: 'T', description: 'D', avatarPath: null },
    theme: {
      backgroundDark: '#000000',
      backgroundLight: '#ffffff',
      textDark: '#ffffff',
      textLight: '#222222',
      accentColor: '#0085ff',
      faviconPath: '/assets/favicon.png',
    },
    links: [
      {
        text: 'Restored Link',
        url: 'https://restored.example',
        description: '',
            iconType: 'fa',
        iconValue: 'fa-link',
        iconColor: null,
        textColor: '#ffffff',
        colorMode: 'solid',
        colorFrom: '#000000',
        colorTo: '#000000',
        borderColor: null,
      },
    ],
  };
  const archive = gzipSync(createTar([{ name: 'seed.json', data: Buffer.from(JSON.stringify(seed)) }]));

  const good = new FormData();
  good.set('csrf', csrf);
  good.set('archive', new File([archive], 'backup.tar.gz', { type: 'application/gzip' }));
  const restored = await ctx.app.request('/admin/restore', { method: 'POST', headers, body: good });
  assert.equal(restored.status, 302);
  assert.equal(getProfile(ctx.db).name, 'Restored Name');
  assert.equal(listLinks(ctx.db).length, 1);

  const bad = new FormData();
  bad.set('csrf', csrf);
  bad.set('archive', new File([Buffer.from('not a tarball')], 'bad.tar.gz', { type: 'application/gzip' }));
  const rejected = await ctx.app.request('/admin/restore', { method: 'POST', headers, body: bad });
  assert.equal(rejected.status, 302);
  assert.match(rejected.headers.get('location') ?? '', /error=/);
  assert.equal(getProfile(ctx.db).name, 'Restored Name');
});

test('reorder ignores duplicate ids', async (t) => {
  const ctx = makeTestApp({ seed: false });
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };
  const add = (text: string) =>
    ctx.app.request('/admin/links', {
      method: 'POST',
      headers,
      body: formBody({ csrf, text, url: `https://${text}.example`, iconType: 'fa', iconValue: 'fa-link' }),
    });
  await add('one');
  await add('two');
  const before = listLinks(ctx.db).map((link) => link.id);

  const res = await ctx.app.request('/admin/links/reorder', {
    method: 'POST',
    headers,
    body: formBody({ csrf, order: `${before[0]},${before[0]}` }),
  });
  assert.equal(res.status, 302);
  assert.deepEqual(listLinks(ctx.db).map((link) => link.id), before);
});

test('admin can publish an OpenPGP public key at /pgp.asc', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  assert.equal((await ctx.app.request('/pgp.asc')).status, 404);

  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };
  const { armored } = makeTestPublicKey('me@example.com');

  const res = await ctx.app.request('/admin/pgp', {
    method: 'POST',
    headers,
    body: formBody({ csrf, pgpKey: armored }),
  });
  assert.equal(res.status, 302);
  assert.equal(getPgpKey(ctx.db), armored);

  const served = await ctx.app.request('/pgp.asc');
  assert.equal(served.status, 200);
  assert.match(served.headers.get('content-type') ?? '', /application\/pgp-keys/);
  assert.equal(await served.text(), armored);

  // An empty submission clears the key.
  const cleared = await ctx.app.request('/admin/pgp', {
    method: 'POST',
    headers,
    body: formBody({ csrf, pgpKey: '   ' }),
  });
  assert.equal(cleared.status, 302);
  assert.equal(getPgpKey(ctx.db), null);
  assert.equal((await ctx.app.request('/pgp.asc')).status, 404);
});

test('admin rejects private, malformed, and CSRF-less OpenPGP key submissions', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  const headers = { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS };

  const privateRes = await ctx.app.request('/admin/pgp', {
    method: 'POST',
    headers,
    body: formBody({
      csrf,
      pgpKey: armorBlock('PRIVATE KEY BLOCK', makeTestPublicKey().binary),
    }),
  });
  assert.equal(privateRes.status, 302);
  assert.match(privateRes.headers.get('location') ?? '', /error=/);
  assert.equal(getPgpKey(ctx.db), null);

  const junkRes = await ctx.app.request('/admin/pgp', {
    method: 'POST',
    headers,
    body: formBody({ csrf, pgpKey: 'not a key' }),
  });
  assert.equal(junkRes.status, 302);
  assert.match(junkRes.headers.get('location') ?? '', /error=/);
  assert.equal(getPgpKey(ctx.db), null);

  const noCsrf = await ctx.app.request('/admin/pgp', {
    method: 'POST',
    headers: { cookie: `session=${session}; csrf=${csrf}`, ...FORM_HEADERS },
    body: formBody({ csrf: 'wrong', pgpKey: makeTestPublicKey().armored }),
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(getPgpKey(ctx.db), null);
});

test('Web Key Directory serves the binary key for matching hashes (direct and advanced)', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { armored, binary } = makeTestPublicKey('joe.doe@example.org');
  const hash = wkdHashForEmail('joe.doe@example.org');
  assert.ok(hash !== undefined);

  // No key configured: WKD is not advertised.
  assert.equal((await ctx.app.request('/.well-known/openpgpkey/policy')).status, 404);
  assert.equal((await ctx.app.request(`/.well-known/openpgpkey/hu/${hash}`)).status, 404);

  savePgpKey(ctx.db, armored);

  const direct = await ctx.app.request(`/.well-known/openpgpkey/hu/${hash}?l=joe.doe`);
  assert.equal(direct.status, 200);
  assert.match(direct.headers.get('content-type') ?? '', /application\/octet-stream/);
  assert.deepEqual(new Uint8Array(await direct.arrayBuffer()), binary);

  const head = await ctx.app.request(`/.well-known/openpgpkey/hu/${hash}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const advanced = await ctx.app.request(`/.well-known/openpgpkey/example.org/hu/${hash}`);
  assert.equal(advanced.status, 200);
  assert.deepEqual(new Uint8Array(await advanced.arrayBuffer()), binary);
  assert.equal(
    (await ctx.app.request(`/.well-known/openpgpkey/other.org/hu/${hash}`)).status,
    404,
  );

  assert.equal(
    (await ctx.app.request('/.well-known/openpgpkey/hu/00000000000000000000000000000000')).status,
    404,
  );

  const directPolicy = await ctx.app.request('/.well-known/openpgpkey/policy');
  assert.equal(directPolicy.status, 200);
  assert.equal(await directPolicy.text(), '');
  assert.equal((await ctx.app.request('/.well-known/openpgpkey/example.org/policy')).status, 200);
  // The mail-based update protocol is not implemented.
  assert.equal((await ctx.app.request('/.well-known/openpgpkey/submission-address')).status, 404);
});

test('public discovery endpoints advertise the OpenPGP key when set', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { armored } = makeTestPublicKey('me@example.com');
  savePgpKey(ctx.db, armored);

  const contact = JSON.parse(await (await ctx.app.request('/contact.json')).text()) as {
    pgpKey?: string;
  };
  assert.equal(contact.pgpKey, 'http://localhost/pgp.asc');

  const vcf = await (await ctx.app.request('/contact.vcf')).text();
  assert.match(vcf, /KEY;MEDIATYPE=application\/pgp-keys:http:\/\/localhost\/pgp\.asc/);

  const llms = await (await ctx.app.request('/llms.txt')).text();
  assert.match(llms, /OpenPGP key: http:\/\/localhost\/pgp\.asc/);

  const wf = await ctx.app.request('/.well-known/webfinger?resource=acct:me@localhost');
  assert.equal(wf.status, 200);
  const jrd = JSON.parse(await wf.text()) as {
    links: Array<{ rel: string; type?: string; href: string }>;
  };
  assert.ok(
    jrd.links.some((link) => link.type === 'application/pgp-keys' && /\/pgp\.asc$/.test(link.href)),
  );

  const homeRes = await ctx.app.request('/');
  assert.match(
    homeRes.headers.get('link') ?? '',
    /<\/pgp\.asc>; rel="alternate"; type="application\/pgp-keys"/,
  );
  assert.match(
    await homeRes.text(),
    /<link rel="alternate" type="application\/pgp-keys" href="\/pgp\.asc">/,
  );

  // Without a key, none of these are emitted.
  savePgpKey(ctx.db, null);
  assert.doesNotMatch(await (await ctx.app.request('/')).text(), /pgp\.asc/);
  assert.doesNotMatch(await (await ctx.app.request('/llms.txt')).text(), /pgp\.asc/);
  assert.doesNotMatch(await (await ctx.app.request('/contact.vcf')).text(), /pgp\.asc/);
});
