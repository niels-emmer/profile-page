import assert from 'node:assert/strict';
import { test } from 'node:test';
import { totpCode } from '../src/totp.ts';
import { getAuth, listPasskeys, type AuthRecord } from '../src/db.ts';
import { FORM_HEADERS, cookieHeader, cookiesFrom, formBody, login, makeTestApp } from './helpers.ts';
import { createPasskeyFixture } from './webauthn-helpers.ts';

type Jar = Record<string, string>;

function merge(jar: Jar, response: Response): Jar {
  return { ...jar, ...cookiesFrom(response) };
}

function headers(jar: Jar) {
  return { cookie: cookieHeader(jar), ...FORM_HEADERS };
}

async function post(
  app: ReturnType<typeof makeTestApp>['app'],
  path: string,
  jar: Jar,
  fields: Record<string, string>,
): Promise<Response> {
  return app.request(path, { method: 'POST', headers: headers(jar), body: formBody(fields) });
}

async function loginTotp(
  app: ReturnType<typeof makeTestApp>['app'],
  code: string,
): Promise<{ jar: Jar; csrf: string; response: Response; firstStep: Response }> {
  const page = await app.request('/login');
  let jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';
  const firstStep = await app.request('/login', {
    method: 'POST',
    headers: headers(jar),
    body: formBody({ csrf, password: 'test-password' }),
  });
  jar = merge(jar, firstStep);
  const response = await post(app, '/login/totp', jar, { csrf, code });
  jar = merge(jar, response);
  return { jar, csrf, response, firstStep };
}

test('admin can enroll TOTP with a confirmed code, and login then requires it', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  let jar: Jar = { session, csrf };

  // Starting setup requires the current password.
  let res = await post(ctx.app, '/admin/totp/begin', jar, {
    csrf,
    currentPassword: 'wrong-password',
  });
  assert.equal(res.status, 302);
  assert.equal(getAuth(ctx.db)?.totpSecret, '');

  // Begin setup: a pending secret is generated but not yet enabled.
  res = await post(ctx.app, '/admin/totp/begin', jar, {
    csrf,
    currentPassword: 'test-password',
  });
  assert.equal(res.status, 302);
  const pending = getAuth(ctx.db);
  assert.ok(pending !== undefined);
  assert.equal(pending.totpEnabled, false);
  assert.match(pending.totpSecret, /^[A-Z2-7]{32}$/);

  // The admin page shows the QR setup and manual key while pending.
  const adminPage = await ctx.app.request('/admin', { headers: { cookie: cookieHeader(jar) } });
  const adminHtml = await adminPage.text();
  assert.match(adminHtml, /Manual key:/);
  assert.ok(adminHtml.includes(pending.totpSecret));
  assert.match(adminHtml, /class="qr-code-svg"/);

  // A wrong code does not enable it.
  res = await post(ctx.app, '/admin/totp/enable', jar, { csrf, code: '000000' });
  assert.equal(res.status, 302);
  assert.equal(getAuth(ctx.db)?.totpEnabled, false);

  // The right code enables it and rotates the session secret.
  const code = totpCode(pending.totpSecret);
  res = await post(ctx.app, '/admin/totp/enable', jar, { csrf, code });
  assert.equal(res.status, 302);
  assert.equal(getAuth(ctx.db)?.totpEnabled, true);
  const newSession = cookiesFrom(res)['session'] ?? '';
  assert.ok(newSession.length > 0 && newSession !== session);
  jar = merge(jar, res);

  // The old session is now invalid, the new one works.
  const oldSessionRes = await ctx.app.request('/admin', {
    headers: { cookie: `session=${session}` },
  });
  assert.equal(oldSessionRes.status, 302);
  assert.equal(oldSessionRes.headers.get('location'), '/login');
  const newSessionRes = await ctx.app.request('/admin', {
    headers: { cookie: cookieHeader(jar) },
  });
  assert.equal(newSessionRes.status, 200);
  assert.match(await newSessionRes.text(), /Disable two-factor authentication/);

  // Password alone now redirects to the TOTP step.
  const attempt = await loginTotp(ctx.app, 'wrongcode');
  assert.equal(attempt.firstStep.status, 302);
  assert.equal(attempt.firstStep.headers.get('location'), '/login/totp');
  assert.equal(cookiesFrom(attempt.firstStep)['session'], undefined);
  assert.equal(attempt.response.status, 401);

  // GET /login/totp without the pending cookie redirects back to /login.
  const noPending = await ctx.app.request('/login/totp');
  assert.equal(noPending.status, 302);
  assert.equal(noPending.headers.get('location'), '/login');

  // The right code signs in. Use the next step (the enrollment step was just
  // accepted, and replay protection rejects that same step).
  const loginAuth = getAuth(ctx.db) as AuthRecord;
  const loginCode = totpCode(loginAuth.totpSecret, Date.now() + 30_000);
  const ok = await loginTotp(ctx.app, loginCode);
  assert.equal(ok.response.status, 302);
  assert.equal(ok.response.headers.get('location'), '/admin');
  assert.ok((ok.jar['session'] ?? '').length > 0);

  // The same code cannot be replayed for a second login.
  const replay = await loginTotp(ctx.app, loginCode);
  assert.equal(replay.response.status, 401);
  assert.equal(replay.jar['session'], undefined);

  // Disabling requires the current password and rotates the session again.
  const sessionJar: Jar = { session: ok.jar['session'] ?? '', csrf: ok.csrf };
  res = await post(ctx.app, '/admin/totp/disable', sessionJar, {
    csrf: sessionJar['csrf'] ?? '',
    currentPassword: 'wrong-password',
  });
  assert.equal(getAuth(ctx.db)?.totpEnabled, true);
  res = await post(ctx.app, '/admin/totp/disable', sessionJar, {
    csrf: sessionJar['csrf'] ?? '',
    currentPassword: 'test-password',
  });
  assert.equal(getAuth(ctx.db)?.totpEnabled, false);
  assert.equal(getAuth(ctx.db)?.totpSecret, '');
  const rotated = cookiesFrom(res)['session'] ?? '';
  assert.ok(rotated.length > 0 && rotated !== sessionJar['session']);
});

test('passkeys register, sign in without a password, and require the password to remove', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  let jar: Jar = { session, csrf };

  // Starting passkey registration requires the current password.
  let res = await post(ctx.app, '/admin/passkeys/options', jar, {
    csrf,
    currentPassword: 'wrong-password',
  });
  assert.equal(res.status, 401);

  // Request registration options (sets a challenge cookie).
  res = await post(ctx.app, '/admin/passkeys/options', jar, {
    csrf,
    currentPassword: 'test-password',
  });
  assert.equal(res.status, 200);
  const options = (await res.json()) as {
    challenge: string;
    rp: { id: string };
    user: { id: string };
  };
  assert.ok(options.challenge.length > 0);
  jar = merge(jar, res);

  const fixture = createPasskeyFixture(options.rp.id, 'http://localhost');
  const registered = fixture.register(options.challenge);

  // Missing challenge cookie: rejected.
  const sessionOnly: Jar = { session: jar['session'] ?? '', csrf };
  const noCookie = await post(ctx.app, '/admin/passkeys', sessionOnly, {
    csrf,
    label: 'Should fail',
    clientDataJSON: registered.clientDataJSON,
    attestationObject: registered.attestationObject,
  });
  assert.equal(noCookie.status, 400);

  res = await post(ctx.app, '/admin/passkeys', jar, {
    csrf,
    label: 'Test laptop',
    clientDataJSON: registered.clientDataJSON,
    attestationObject: registered.attestationObject,
  });
  assert.equal(res.status, 200);
  const saved = (await res.json()) as { ok: boolean; redirect: string };
  assert.equal(saved.ok, true);
  jar = merge(jar, res);
  assert.equal(listPasskeys(ctx.db).length, 1);
  assert.equal(listPasskeys(ctx.db)[0]?.label, 'Test laptop');

  // Enrolling a passkey rotates the session secret.
  const oldSession = await ctx.app.request('/admin', {
    headers: { cookie: `session=${session}` },
  });
  assert.equal(oldSession.status, 302);

  // The admin page lists the passkey.
  const adminPage = await ctx.app.request('/admin', { headers: { cookie: cookieHeader(jar) } });
  assert.match(await adminPage.text(), /Test laptop/);

  // Password-only login is refused while a passkey is enrolled.
  const page = await ctx.app.request('/login');
  let loginJar = cookiesFrom(page);
  const loginCsrf = loginJar['csrf'] ?? '';
  const loginPageHtml = await page.text();
  assert.match(loginPageHtml, /data-passkey-login/);
  assert.match(loginPageHtml, /Password sign-in is disabled/);
  res = await post(ctx.app, '/login', loginJar, {
    csrf: loginCsrf,
    password: 'test-password',
  });
  assert.equal(res.status, 401);
  assert.equal(cookiesFrom(res)['session'], undefined);

  // Passkey sign-in (passwordless) succeeds.
  res = await post(ctx.app, '/login/passkey/options', loginJar, { csrf: loginCsrf });
  assert.equal(res.status, 200);
  const loginOptions = (await res.json()) as { challenge: string };
  loginJar = merge(loginJar, res);
  const assertion = fixture.assert(loginOptions.challenge, { counter: 1 });
  const assertionFields = {
    csrf: loginCsrf,
    credentialId: assertion.credentialId,
    clientDataJSON: assertion.clientDataJSON,
    authenticatorData: assertion.authenticatorData,
    signature: assertion.signature,
  };
  const challengeJar = loginJar;
  res = await post(ctx.app, '/login/passkey/verify', loginJar, assertionFields);
  assert.equal(res.status, 200);
  const verified = (await res.json()) as { ok: boolean };
  assert.equal(verified.ok, true);
  loginJar = merge(loginJar, res);
  assert.ok((loginJar['session'] ?? '').length > 0);

  // Replaying the captured request (same challenge cookie + assertion) fails:
  // the challenge is single-use server-side.
  res = await post(ctx.app, '/login/passkey/verify', challengeJar, assertionFields);
  assert.equal(res.status, 400);
  const signedIn = await ctx.app.request('/admin', {
    headers: { cookie: cookieHeader(loginJar) },
  });
  assert.equal(signedIn.status, 200);
  assert.equal(listPasskeys(ctx.db)[0]?.counter, 1);

  // Replaying the same assertion (counter 1) is rejected; counter 2 succeeds.
  res = await post(ctx.app, '/login/passkey/options', loginJar, { csrf: loginCsrf });
  const nextOptions = (await res.json()) as { challenge: string };
  let nextJar = merge(loginJar, res);
  const stale = fixture.assert(nextOptions.challenge, { counter: 1 });
  res = await post(ctx.app, '/login/passkey/verify', nextJar, {
    csrf: loginCsrf,
    credentialId: stale.credentialId,
    clientDataJSON: stale.clientDataJSON,
    authenticatorData: stale.authenticatorData,
    signature: stale.signature,
  });
  assert.equal(res.status, 401);

  res = await post(ctx.app, '/login/passkey/options', loginJar, { csrf: loginCsrf });
  const thirdOptions = (await res.json()) as { challenge: string };
  nextJar = merge(loginJar, res);
  const fresh = fixture.assert(thirdOptions.challenge, { counter: 2 });
  res = await post(ctx.app, '/login/passkey/verify', nextJar, {
    csrf: loginCsrf,
    credentialId: fresh.credentialId,
    clientDataJSON: fresh.clientDataJSON,
    authenticatorData: fresh.authenticatorData,
    signature: fresh.signature,
  });
  assert.equal(res.status, 200);

  // Removing the passkey requires the current password.
  const adminSession = cookiesFrom(res)['session'] ?? '';
  const adminJar: Jar = { session: adminSession, csrf: loginCsrf };
  const passkeyId = listPasskeys(ctx.db)[0]?.id ?? 0;
  res = await post(ctx.app, `/admin/passkeys/${passkeyId}/delete`, adminJar, {
    csrf: loginCsrf,
    currentPassword: 'wrong-password',
  });
  assert.equal(listPasskeys(ctx.db).length, 1);
  res = await post(ctx.app, `/admin/passkeys/${passkeyId}/delete`, adminJar, {
    csrf: loginCsrf,
    currentPassword: 'test-password',
  });
  assert.equal(listPasskeys(ctx.db).length, 0);

  // With no factors left, password login works again.
  const finalLogin = await login(ctx.app);
  assert.equal(finalLogin.response.status, 302);
  assert.equal(finalLogin.response.headers.get('location'), '/admin');
  assert.ok(finalLogin.session.length > 0);
});

test('with TOTP and a passkey enabled, password needs the code and a passkey signs in directly', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const { csrf, session } = await login(ctx.app);
  let jar: Jar = { session, csrf };

  // Enable TOTP.
  let res = await post(ctx.app, '/admin/totp/begin', jar, {
    csrf,
    currentPassword: 'test-password',
  });
  assert.equal(res.status, 302);
  const pending = getAuth(ctx.db) as AuthRecord;
  const code = totpCode(pending.totpSecret);
  res = await post(ctx.app, '/admin/totp/enable', jar, { csrf, code });
  assert.equal(res.status, 302);
  assert.equal(getAuth(ctx.db)?.totpEnabled, true);
  jar = merge(jar, res);

  // Register a passkey alongside TOTP.
  res = await post(ctx.app, '/admin/passkeys/options', jar, {
    csrf,
    currentPassword: 'test-password',
  });
  assert.equal(res.status, 200);
  const options = (await res.json()) as { challenge: string; rp: { id: string } };
  jar = merge(jar, res);
  const fixture = createPasskeyFixture(options.rp.id, 'http://localhost');
  const registered = fixture.register(options.challenge);
  res = await post(ctx.app, '/admin/passkeys', jar, {
    csrf,
    label: 'Test laptop',
    clientDataJSON: registered.clientDataJSON,
    attestationObject: registered.attestationObject,
  });
  assert.equal(res.status, 200);
  assert.equal(listPasskeys(ctx.db).length, 1);

  // Both sign-in paths are offered on the login page.
  const page = await ctx.app.request('/login');
  let loginJar = cookiesFrom(page);
  const loginCsrf = loginJar['csrf'] ?? '';
  const html = await page.text();
  assert.match(html, /data-passkey-login/);
  assert.match(html, /name="password"/);

  // Password alone still goes to the TOTP step, no session.
  res = await post(ctx.app, '/login', loginJar, { csrf: loginCsrf, password: 'test-password' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login/totp');
  assert.equal(cookiesFrom(res)['session'], undefined);

  // A passkey is a complete factor: it signs in without TOTP.
  res = await post(ctx.app, '/login/passkey/options', loginJar, { csrf: loginCsrf });
  assert.equal(res.status, 200);
  const loginOptions = (await res.json()) as { challenge: string };
  loginJar = merge(loginJar, res);
  const assertion = fixture.assert(loginOptions.challenge, { counter: 1 });
  res = await post(ctx.app, '/login/passkey/verify', loginJar, {
    csrf: loginCsrf,
    credentialId: assertion.credentialId,
    clientDataJSON: assertion.clientDataJSON,
    authenticatorData: assertion.authenticatorData,
    signature: assertion.signature,
  });
  assert.equal(res.status, 200);
  const finalJar = merge(loginJar, res);
  const admin = await ctx.app.request('/admin', { headers: { cookie: cookieHeader(finalJar) } });
  assert.equal(admin.status, 200);
});

test('passkey login options require CSRF and a registered passkey', async (t) => {
  const ctx = makeTestApp();
  t.after(() => ctx.cleanup());
  const page = await ctx.app.request('/login');
  const jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';

  const badCsrf = await post(ctx.app, '/login/passkey/options', jar, { csrf: 'nope' });
  assert.equal(badCsrf.status, 403);

  const noPasskey = await post(ctx.app, '/login/passkey/options', jar, { csrf });
  assert.equal(noPasskey.status, 400);
});
