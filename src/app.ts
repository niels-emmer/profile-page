import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import type { DatabaseSync } from 'node:sqlite';
import {
  AUTH_TOKEN_TTL_MS,
  CSRF_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  RateLimiter,
  createAuthToken,
  createSessionToken,
  csrfMatches,
  generateCsrfToken,
  hashPasswordAsync,
  verifyAuthToken,
  verifyPasswordAsync,
  verifySessionToken,
} from './auth.ts';
import { BackupError, MAX_ARCHIVE_BYTES, buildBackup, restoreBackup } from './backup.ts';
import type { Config } from './config.ts';
import { renderContactJson, renderVCard, renderWebFinger, vcardSlug } from './contact.ts';
import { DEFAULT_THEME } from './defaults.ts';
import {
  claimTotpStep,
  consumeChallenge,
  createLink,
  createPasskey,
  deleteLink,
  deletePasskey,
  getEntity,
  getLinkByShortlink,
  getLinkSettings,
  getPasskey,
  getPasskeyByCredentialId,
  getPgpKey,
  getProfile,
  getProfileUpdatedAt,
  getTheme,
  listLinks,
  listPasskeys,
  reorderLinks,
  saveAuth,
  saveEntity,
  saveLinkSettings,
  savePgpKey,
  saveProfile,
  saveTheme,
  updateLink,
  updatePasskeyUsage,
  type AuthRecord,
} from './db.ts';
import {
  PgpError,
  normalizeArmoredKey,
  parseArmoredPublicKey,
  wkdEntries,
} from './pgp.ts';
import {
  renderAdminPage,
  renderLlmsTxt,
  renderLoginPage,
  renderProfilePage,
  renderRobotsTxt,
  renderSetPasswordPage,
  renderSitemap,
  renderTotpPage,
} from './render.ts';
import { generateTotpSecret, verifyTotp } from './totp.ts';
import type { BackgroundSettings, NewLink, ThemeSettings } from './types.ts';
import {
  WebAuthnError,
  base64urlToBytes,
  bytesToBase64url,
  verifyAssertion,
  verifyRegistration,
} from './webauthn.ts';
import { MAX_BACKGROUND_BYTES, UploadError, deleteUpload, saveImage } from './upload.ts';
import {
  MAX_LINK_DESCRIPTION,
  MAX_SHORTLINK_LENGTH,
  cleanMultiline,
  cleanText,
  isBackgroundAttachment,
  isBackgroundPosition,
  isBackgroundSize,
  isEmail,
  isHexColor,
  isHttpUrl,
  isOpacity,
  isSafeAssetPath,
  isSafeAssetRef,
  isTelephone,
  isThemeMode,
  normalizeShortlink,
  parseLines,
  shortlinkProblem,
} from './validate.ts';

export interface AppDeps {
  config: Config;
  db: DatabaseSync;
  auth: AuthRecord;
  /** Directory served for bundled assets. Defaults to `./public`. */
  publicDir?: string;
}

// Inline styles are required: the public page emits a per-request <style> block
// and inline style attributes for link colours. Scripts are external only.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

/**
 * A safe root-level file the owner may drop in `DATA_DIR/root/` (e.g. a Google
 * site-verification HTML file). No slashes or leading dots, so it cannot escape
 * the directory; only text-ish verification file types are served.
 */
const ROOT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|htm|xml|txt)$/;

function rootFileMime(name: string): string {
  if (name.endsWith('.xml')) return 'application/xml; charset=utf-8';
  if (name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'text/html; charset=utf-8';
}

const LOGIN_BODY_LIMIT = 16 * 1024;
const PENDING_COOKIE = 'login_pending';
const WEBAUTHN_COOKIE = 'webauthn_challenge';
const PASSKEY_USER_HANDLE = bytesToBase64url(Buffer.from('profile-page-admin', 'utf8'));
const TEXT_BODY_LIMIT = 64 * 1024;
const PGP_BODY_LIMIT = 512 * 1024;
const AVATAR_BODY_LIMIT = 6 * 1024 * 1024;
const IMAGE_BODY_LIMIT = 6 * 1024 * 1024;
const BACKGROUND_BODY_LIMIT = MAX_BACKGROUND_BYTES + 1024 * 1024;

/**
 * Cap every urlencoded form that only carries text. `parseBody()` buffers the
 * whole request, so without this an authenticated client could make the server
 * hold an arbitrarily large body. Multipart routes set their own larger cap.
 */
const formLimit = bodyLimit({ maxSize: TEXT_BODY_LIMIT });

export function createApp(deps: AppDeps): Hono {
  const { config, db, auth } = deps;
  const publicDir = deps.publicDir ?? './public';
  const loginLimiter = new RateLimiter(5, 15 * 60 * 1000);
  // Password changes and factor enrolment probe the current password.
  const passwordLimiter = new RateLimiter(10, 15 * 60 * 1000);
  // Confirming a pending TOTP secret is a 6-digit code check; throttle it.
  const totpLimiter = new RateLimiter(5, 15 * 60 * 1000);
  const app = new Hono();

  /* ---------------------------- security headers ------------------------- */

  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    // Admin and login flows embed the CSRF token or challenge data; never let a
    // cache serve them.
    const path = c.req.path;
    if (
      path === '/login' ||
      path.startsWith('/login/') ||
      path === '/admin' ||
      path.startsWith('/admin/') ||
      path === '/logout'
    ) {
      c.header('Cache-Control', 'no-store');
    }
    if (config.secureCookies) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    await next();
  });

  /* -------------------------------- helpers ------------------------------ */

  function formField(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === 'string' ? value : '';
  }

  function emptyToNull(value: string): string | null {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  /** Which colour scheme a background request targets. */
  function themeSlot(value: string): 'dark' | 'light' | undefined {
    return value === 'dark' || value === 'light' ? value : undefined;
  }

  function withBackground(
    theme: ThemeSettings,
    slot: 'dark' | 'light',
    background: BackgroundSettings,
  ): ThemeSettings {
    return slot === 'dark'
      ? { ...theme, backgroundImageDark: background }
      : { ...theme, backgroundImageLight: background };
  }

  function clientIp(c: Context): string {
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded !== undefined && forwarded.length > 0) {
      // The trusted reverse proxy sets (or appends) the real client address
      // last, so the last valid IP entry is the one we can trust; earlier
      // entries are client-controlled. Non-IP values are ignored.
      const parts = forwarded
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const candidate = parts[index];
        if (candidate !== undefined && isIP(candidate) !== 0) return candidate;
      }
    }
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /**
   * Absolute base URL for meta tags and discovery files.
   *
   * `BASE_URL` is authoritative. Without it we use the request's own Host header
   * (set by the trusted reverse proxy) and the proxy-supplied scheme, but never
   * `X-Forwarded-Host`: that header is client-controlled on proxies that pass it
   * through, so trusting it lets an attacker poison canonical/OG/JSON-LD URLs,
   * short links, and the WebAuthn RP ID/origin.
   */
  function requestBaseUrl(c: Context): string {
    if (config.baseUrl !== undefined) return config.baseUrl.replace(/\/+$/, '');
    const url = new URL(c.req.url);
    const forwardedProto = c.req.header('x-forwarded-proto')?.split(',').pop()?.trim();
    const scheme =
      forwardedProto === 'https' || forwardedProto === 'http'
        ? forwardedProto
        : url.protocol.replace(':', '');
    return `${scheme}://${url.host}`;
  }

  function ensureCsrf(c: Context): string {
    const existing = getCookie(c, CSRF_COOKIE);
    if (existing !== undefined && existing.length > 0) return existing;
    const token = generateCsrfToken();
    setCookie(c, CSRF_COOKIE, token, {
      path: '/',
      httpOnly: false,
      sameSite: 'Lax',
      secure: config.secureCookies,
      maxAge: SESSION_TTL_SECONDS,
    });
    return token;
  }

  function csrfOk(c: Context, formToken: string): boolean {
    return csrfMatches(getCookie(c, CSRF_COOKIE), formToken);
  }

  function isAuthenticated(c: Context): boolean {
    const token = getCookie(c, SESSION_COOKIE);
    return token !== undefined && verifySessionToken(auth.sessionSecret, token);
  }

  function hasPasskeys(): boolean {
    return listPasskeys(db).length > 0;
  }

  function issueSession(c: Context): void {
    setCookie(c, SESSION_COOKIE, createSessionToken(auth.sessionSecret), {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.secureCookies,
      maxAge: SESSION_TTL_SECONDS,
    });
  }

  function setShortCookie(c: Context, name: string, value: string, path: string): void {
    setCookie(c, name, value, {
      path,
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.secureCookies,
      maxAge: AUTH_TOKEN_TTL_MS / 1000,
    });
  }

  function clearShortCookie(c: Context, name: string, path: string): void {
    setCookie(c, name, '', {
      path,
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.secureCookies,
      maxAge: 0,
    });
  }

  /** RP ID and origin for WebAuthn; from BASE_URL when set, else the request. */
  function webauthnContext(c: Context): { rpId: string; origin: string } {
    const url = new URL(requestBaseUrl(c));
    return { rpId: url.hostname, origin: url.origin };
  }

  function renderLogin(c: Context, error?: string): string {
    const passkeyAvailable = hasPasskeys();
    return renderLoginPage(ensureCsrf(c), error, {
      passkeyAvailable,
      passwordDisabled: passkeyAvailable && !auth.totpEnabled,
    });
  }

  /** Rotate the session secret, invalidating every issued session token. */
  function invalidateSessions(): void {
    auth.sessionSecret = randomBytes(32).toString('hex');
    saveAuth(db, auth);
  }

  /**
   * Rotate the session secret (signing out every other session) and re-issue
   * the current one. Persists the whole in-memory auth record.
   */
  function rotateSession(c: Context): void {
    invalidateSessions();
    issueSession(c);
  }

  /** Gate every /admin route before any body is read. */
  const authGuard = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (!isAuthenticated(c)) return c.redirect('/login');
    // First login with the bootstrap password: force a password change before
    // anything else. The password routes themselves stay reachable.
    if (auth.mustChangePassword) {
      const path = c.req.path;
      if (path !== '/admin/set-password' && path !== '/admin/password') {
        return c.redirect('/admin/set-password');
      }
    }
    await next();
  };
  app.use('/admin', authGuard);
  app.use('/admin/*', authGuard);

  /**
   * Persist a new password, rotate the session secret (signing out every other
   * session), and re-issue the current session so the user stays logged in.
   */
  async function applyPasswordChange(c: Context, next: string): Promise<void> {
    const salt = randomBytes(16).toString('hex');
    const hash = await hashPasswordAsync(next, salt);
    // The in-memory record is what the session guard and login check; keep it
    // in sync so the change takes effect immediately. Enrolled factors stay.
    auth.passwordHash = hash;
    auth.passwordSalt = salt;
    auth.mustChangePassword = false;
    rotateSession(c);
  }

  function parseLinkForm(body: Record<string, unknown>): NewLink {
    return {
      text: formField(body, 'text').trim(),
      url: formField(body, 'url').trim(),
      description: cleanMultiline(formField(body, 'description'), MAX_LINK_DESCRIPTION),
      shortlink: normalizeShortlink(formField(body, 'shortlink')) || null,
      iconType: formField(body, 'iconType') === 'image' ? 'image' : 'fa',
      iconValue: formField(body, 'iconValue').trim(),
      iconColor: emptyToNull(formField(body, 'iconColor')),
      textColor: formField(body, 'textColor') || '#ffffff',
      colorMode: formField(body, 'colorMode') === 'gradient' ? 'gradient' : 'solid',
      colorFrom: formField(body, 'colorFrom') || '#0085ff',
      colorTo: formField(body, 'colorTo') || '#0085ff',
      borderColor: emptyToNull(formField(body, 'borderColor')),
    };
  }

  /**
   * Resolve a WKD lookup to the owner's binary public key. The hash and
   * (for the advanced method) the email domain must match a User ID email on
   * the key; everything else is a 404, so the directory cannot be enumerated.
   */
  function wkdKeyResponse(
    c: Context,
    hash: string,
    domain?: string,
  ): Response | Promise<Response> {
    const key = getPgpKey(db);
    if (key === null) return c.notFound();
    let parsed;
    try {
      parsed = parseArmoredPublicKey(key);
    } catch {
      return c.notFound();
    }
    const match = wkdEntries(parsed.emails).find(
      (entry) =>
        entry.hash === hash &&
        (domain === undefined || entry.domain === domain.toLowerCase()),
    );
    if (match === undefined) return c.notFound();
    c.header('Content-Type', 'application/octet-stream');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(new Uint8Array(parsed.binary));
  }

  function wkdPolicyResponse(c: Context): Response | Promise<Response> {
    if (getPgpKey(db) === null) return c.notFound();
    // A zero-length policy file is sufficient when there are no policy flags.
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body('');
  }

  /* -------------------------------- public ------------------------------- */

  app.get('/health', (c) => c.text('ok'));

  app.get('/', (c) => {
    const hasPgpKey = getPgpKey(db) !== null;
    c.header(
      'Link',
      '</contact.vcf>; rel="alternate"; type="text/vcard", </contact.json>; rel="alternate"; type="application/json"' +
        (hasPgpKey ? ', </pgp.asc>; rel="alternate"; type="application/pgp-keys"' : ''),
    );
    return c.html(
      renderProfilePage({
        profile: getProfile(db),
        links: listLinks(db),
        theme: getTheme(db),
        linkSettings: getLinkSettings(db),
        entity: getEntity(db),
        hasPgpKey,
        baseUrl: requestBaseUrl(c),
      }),
    );
  });

  app.get('/robots.txt', (c) => {
    c.header('Content-Type', 'text/plain; charset=utf-8');
    return c.body(renderRobotsTxt(requestBaseUrl(c)));
  });

  app.get('/sitemap.xml', (c) => {
    c.header('Content-Type', 'application/xml; charset=utf-8');
    return c.body(renderSitemap(requestBaseUrl(c), getProfileUpdatedAt(db)));
  });

  app.get('/llms.txt', (c) => {
    c.header('Content-Type', 'text/plain; charset=utf-8');
    return c.body(
      renderLlmsTxt(
        getProfile(db),
        listLinks(db),
        requestBaseUrl(c),
        getEntity(db),
        getPgpKey(db) !== null,
      ),
    );
  });

  app.get('/contact.vcf', (c) => {
    const profile = getProfile(db);
    c.header('Content-Type', 'text/vcard; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${vcardSlug(profile.name)}.vcf"`);
    return c.body(
      renderVCard(
        profile,
        listLinks(db),
        requestBaseUrl(c),
        getProfileUpdatedAt(db),
        getEntity(db),
        getPgpKey(db) !== null,
      ),
    );
  });

  app.get('/contact.json', (c) => {
    c.header('Content-Type', 'application/json; charset=utf-8');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(
      renderContactJson(
        getProfile(db),
        listLinks(db),
        requestBaseUrl(c),
        getEntity(db),
        getPgpKey(db) !== null,
      ),
    );
  });

  app.get('/.well-known/webfinger', (c) => {
    const resource = c.req.query('resource');
    // RFC 7033 §4.2: a missing resource parameter is a client error.
    if (resource === undefined || resource.length === 0) {
      return c.text('Missing resource parameter', 400);
    }
    const jrd = renderWebFinger(
      getProfile(db),
      listLinks(db),
      requestBaseUrl(c),
      resource,
      getPgpKey(db) !== null,
    );
    if (jrd === undefined) return c.notFound();
    c.header('Content-Type', 'application/jrd+json; charset=utf-8');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(jrd);
  });

  /* ------------------------- OpenPGP / WKD ------------------------------- */

  // The owner's ASCII-armored public key, at a fixed path.
  app.get('/pgp.asc', (c) => {
    const key = getPgpKey(db);
    if (key === null) return c.notFound();
    c.header('Content-Type', 'application/pgp-keys; charset=utf-8');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(key);
  });

  // Web Key Directory (draft-koch-openpgp-webkey-service): direct and advanced
  // discovery, plus the policy file that the spec requires when WKD is offered.
  app.get('/.well-known/openpgpkey/policy', (c) => wkdPolicyResponse(c));
  app.get('/.well-known/openpgpkey/hu/:hash', (c) =>
    wkdKeyResponse(c, c.req.param('hash')),
  );
  app.get('/.well-known/openpgpkey/:domain/policy', (c) => wkdPolicyResponse(c));
  app.get('/.well-known/openpgpkey/:domain/hu/:hash', (c) =>
    wkdKeyResponse(c, c.req.param('hash'), c.req.param('domain')),
  );

  /* --------------------------------- auth -------------------------------- */

  app.get('/login', (c) => {
    if (isAuthenticated(c)) return c.redirect('/admin');
    return c.html(renderLogin(c));
  });

  app.post('/login', bodyLimit({ maxSize: LOGIN_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) {
      return c.html(renderLogin(c, 'Invalid request. Try again.'), 403);
    }
    const ip = clientIp(c);
    if (loginLimiter.isBlocked(ip)) {
      return c.html(renderLogin(c, 'Too many attempts. Try again later.'), 429);
    }
    // Reserve the attempt before the expensive password check, so concurrent
    // requests cannot all slip past the limiter while the first one is hashing.
    loginLimiter.record(ip);
    const password = formField(body, 'password');
    if (!(await verifyPasswordAsync(password, auth.passwordHash, auth.passwordSalt))) {
      return c.html(renderLogin(c, 'Incorrect password.'), 401);
    }
    // The password was correct: start the second-factor step with a fresh
    // attempt budget rather than counting the password attempt against it.
    loginLimiter.reset(ip);
    if (auth.totpEnabled) {
      // Password is only the first factor; hold the pending state in a
      // short-lived signed cookie until the TOTP code is verified.
      const token = createAuthToken(auth.sessionSecret, 'pending');
      setShortCookie(c, PENDING_COOKIE, token, '/login');
      return c.redirect('/login/totp');
    }
    if (hasPasskeys()) {
      // A passkey is the only usable factor; a correct password alone is not
      // enough to grant a session.
      return c.html(renderLogin(c, 'Use your passkey to sign in.'), 401);
    }
    loginLimiter.reset(ip);
    issueSession(c);
    return c.redirect('/admin');
  });

  app.get('/login/totp', (c) => {
    const pending = verifyAuthToken(
      auth.sessionSecret,
      getCookie(c, PENDING_COOKIE) ?? '',
      'pending',
    );
    if (pending === undefined || !auth.totpEnabled) return c.redirect('/login');
    return c.html(renderTotpPage(ensureCsrf(c), c.req.query('error')));
  });

  app.post('/login/totp', bodyLimit({ maxSize: LOGIN_BODY_LIMIT }), async (c) => {
    const pending = verifyAuthToken(
      auth.sessionSecret,
      getCookie(c, PENDING_COOKIE) ?? '',
      'pending',
    );
    if (pending === undefined || !auth.totpEnabled) return c.redirect('/login');
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const ip = clientIp(c);
    if (loginLimiter.isBlocked(ip)) {
      return c.html(renderTotpPage(ensureCsrf(c), 'Too many attempts. Try again later.'), 429);
    }
    loginLimiter.record(ip);
    const result = verifyTotp(
      auth.totpSecret,
      formField(body, 'code'),
      Date.now(),
      auth.totpLastStep,
    );
    if (!result.ok || !claimTotpStep(db, result.step)) {
      return c.html(renderTotpPage(ensureCsrf(c), 'Invalid code. Try again.'), 401);
    }
    auth.totpLastStep = result.step;
    loginLimiter.reset(ip);
    clearShortCookie(c, PENDING_COOKIE, '/login');
    issueSession(c);
    return c.redirect('/admin');
  });

  app.post('/login/passkey/options', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) {
      return c.json({ error: 'Invalid CSRF token' }, 403);
    }
    const ip = clientIp(c);
    if (loginLimiter.isBlocked(ip)) {
      return c.json({ error: 'Too many attempts. Try again later.' }, 429);
    }
    if (!hasPasskeys()) return c.json({ error: 'No passkeys are registered.' }, 400);
    const { rpId } = webauthnContext(c);
    const challenge = bytesToBase64url(randomBytes(32));
    setShortCookie(
      c,
      WEBAUTHN_COOKIE,
      createAuthToken(auth.sessionSecret, 'webauthn-login', challenge),
      '/login',
    );
    return c.json({
      challenge,
      rpId,
      timeout: 60000,
      userVerification: 'required',
      allowCredentials: [],
    });
  });

  app.post('/login/passkey/verify', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) {
      return c.json({ error: 'Invalid CSRF token' }, 403);
    }
    const ip = clientIp(c);
    if (loginLimiter.isBlocked(ip)) {
      return c.json({ error: 'Too many attempts. Try again later.' }, 429);
    }
    const challenge = verifyAuthToken(
      auth.sessionSecret,
      getCookie(c, WEBAUTHN_COOKIE) ?? '',
      'webauthn-login',
    );
    if (challenge === undefined || !consumeChallenge(db, challenge, AUTH_TOKEN_TTL_MS)) {
      return c.json({ error: 'Passkey request expired. Try again.' }, 400);
    }
    try {
      const credentialId = bytesToBase64url(base64urlToBytes(formField(body, 'credentialId')));
      const passkey = getPasskeyByCredentialId(db, credentialId);
      if (passkey === undefined) throw new WebAuthnError('Passkey sign-in failed.');
      const { rpId, origin } = webauthnContext(c);
      const result = verifyAssertion({
        clientDataJSON: base64urlToBytes(formField(body, 'clientDataJSON')),
        authenticatorData: base64urlToBytes(formField(body, 'authenticatorData')),
        signature: base64urlToBytes(formField(body, 'signature')),
        publicKey: passkey.publicKey,
        algorithm: passkey.algorithm,
        counter: passkey.counter,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
      });
      updatePasskeyUsage(db, passkey.id, result.counter);
      loginLimiter.reset(ip);
      clearShortCookie(c, WEBAUTHN_COOKIE, '/login');
      issueSession(c);
      return c.json({ ok: true, redirect: '/admin' });
    } catch {
      loginLimiter.record(ip);
      clearShortCookie(c, WEBAUTHN_COOKIE, '/login');
      return c.json({ error: 'Passkey sign-in failed.' }, 401);
    }
  });

  app.post('/logout', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    // Rotate the signing secret so the token from this session is rejected if
    // replayed, not just forgotten by the browser. Only when there was a valid
    // session: /logout is unauthenticated, so rotating unconditionally would
    // let any visitor with a CSRF cookie sign the admin out.
    if (isAuthenticated(c)) invalidateSessions();
    setCookie(c, SESSION_COOKIE, '', {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.secureCookies,
      maxAge: 0,
    });
    return c.redirect('/login');
  });

  app.post('/admin/password', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const ip = clientIp(c);
    if (passwordLimiter.isBlocked(ip)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Too many attempts. Try again later.'));
    }
    // Reserve before the async check so concurrent guesses cannot bypass the limit.
    passwordLimiter.record(ip);

    const current = formField(body, 'currentPassword');
    const next = formField(body, 'newPassword');
    const confirm = formField(body, 'confirmPassword');

    if (!(await verifyPasswordAsync(current, auth.passwordHash, auth.passwordSalt))) {
      return c.redirect('/admin?error=' + encodeURIComponent('Current password is incorrect'));
    }
    if (next.trim().length < 8) {
      return c.redirect('/admin?error=' + encodeURIComponent('New password must be at least 8 characters'));
    }
    if (next !== confirm) {
      return c.redirect('/admin?error=' + encodeURIComponent('New passwords do not match'));
    }

    await applyPasswordChange(c, next);
    passwordLimiter.reset(ip);
    return c.redirect('/admin?ok=1');
  });

  app.get('/admin/set-password', (c) => {
    // Once the password is changed, this page is no longer needed.
    if (!auth.mustChangePassword) return c.redirect('/admin');
    const error = c.req.query('error');
    return c.html(renderSetPasswordPage(ensureCsrf(c), error));
  });

  app.post('/admin/set-password', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    // Only reachable while the bootstrap password is still in use.
    if (!auth.mustChangePassword) return c.redirect('/admin');

    const next = formField(body, 'newPassword');
    const confirm = formField(body, 'confirmPassword');
    if (next.trim().length < 8) {
      return c.redirect(
        '/admin/set-password?error=' + encodeURIComponent('New password must be at least 8 characters'),
      );
    }
    if (next !== confirm) {
      return c.redirect(
        '/admin/set-password?error=' + encodeURIComponent('New passwords do not match'),
      );
    }

    await applyPasswordChange(c, next);
    return c.redirect('/admin?ok=1');
  });

  /* ---------------------- two-factor / passkeys ------------------------- */

  app.post('/admin/totp/begin', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    if (auth.totpEnabled) {
      return c.redirect('/admin?error=' + encodeURIComponent('Two-factor authentication is already enabled'));
    }
    const ip = clientIp(c);
    if (passwordLimiter.isBlocked(ip)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Too many attempts. Try again later.'));
    }
    passwordLimiter.record(ip);
    if (!(await verifyPasswordAsync(formField(body, 'currentPassword'), auth.passwordHash, auth.passwordSalt))) {
      return c.redirect('/admin?error=' + encodeURIComponent('Current password is incorrect') + '#security');
    }
    passwordLimiter.reset(ip);
    auth.totpSecret = generateTotpSecret();
    auth.totpEnabled = false;
    auth.totpLastStep = -1;
    saveAuth(db, auth);
    return c.redirect('/admin?ok=1#security');
  });

  app.post('/admin/totp/cancel', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    if (!auth.totpEnabled) {
      auth.totpSecret = '';
      auth.totpLastStep = -1;
      saveAuth(db, auth);
    }
    return c.redirect('/admin#security');
  });

  app.post('/admin/totp/enable', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    if (auth.totpEnabled) return c.redirect('/admin?ok=1#security');
    if (auth.totpSecret.length === 0) {
      return c.redirect('/admin?error=' + encodeURIComponent('Start two-factor setup first'));
    }
    const ip = clientIp(c);
    if (totpLimiter.isBlocked(ip)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Too many attempts. Try again later.') + '#security');
    }
    const result = verifyTotp(auth.totpSecret, formField(body, 'code'), Date.now(), -1);
    if (!result.ok) {
      totpLimiter.record(ip);
      return c.redirect('/admin?error=' + encodeURIComponent('Invalid authentication code') + '#security');
    }
    if (!claimTotpStep(db, result.step)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Invalid authentication code') + '#security');
    }
    totpLimiter.reset(ip);
    auth.totpEnabled = true;
    auth.totpLastStep = result.step;
    rotateSession(c);
    return c.redirect('/admin?ok=1#security');
  });

  app.post('/admin/totp/disable', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const ip = clientIp(c);
    if (passwordLimiter.isBlocked(ip)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Too many attempts. Try again later.'));
    }
    passwordLimiter.record(ip);
    if (!(await verifyPasswordAsync(formField(body, 'currentPassword'), auth.passwordHash, auth.passwordSalt))) {
      return c.redirect('/admin?error=' + encodeURIComponent('Current password is incorrect'));
    }
    auth.totpSecret = '';
    auth.totpEnabled = false;
    auth.totpLastStep = -1;
    rotateSession(c);
    passwordLimiter.reset(ip);
    return c.redirect('/admin?ok=1#security');
  });

  app.post('/admin/passkeys/options', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) {
      return c.json({ error: 'Invalid CSRF token' }, 403);
    }
    const ip = clientIp(c);
    if (passwordLimiter.isBlocked(ip)) {
      return c.json({ error: 'Too many attempts. Try again later.' }, 429);
    }
    passwordLimiter.record(ip);
    if (!(await verifyPasswordAsync(formField(body, 'currentPassword'), auth.passwordHash, auth.passwordSalt))) {
      return c.json({ error: 'Current password is incorrect' }, 401);
    }
    passwordLimiter.reset(ip);
    const { rpId } = webauthnContext(c);
    const challenge = bytesToBase64url(randomBytes(32));
    setShortCookie(
      c,
      WEBAUTHN_COOKIE,
      createAuthToken(auth.sessionSecret, 'webauthn-register', challenge),
      '/admin',
    );
    const profile = getProfile(db);
    return c.json({
      challenge,
      rp: { id: rpId, name: 'profile-page' },
      user: {
        id: PASSKEY_USER_HANDLE,
        name: 'admin',
        displayName: profile.name.length > 0 ? profile.name : 'Admin',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
        { type: 'public-key', alg: -8 },
      ],
      timeout: 60000,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: listPasskeys(db).map((passkey) => ({
        type: 'public-key',
        id: passkey.credentialId,
      })),
    });
  });

  app.post('/admin/passkeys', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) {
      return c.json({ error: 'Invalid CSRF token' }, 403);
    }
    const challenge = verifyAuthToken(
      auth.sessionSecret,
      getCookie(c, WEBAUTHN_COOKIE) ?? '',
      'webauthn-register',
    );
    if (challenge === undefined || !consumeChallenge(db, challenge, AUTH_TOKEN_TTL_MS)) {
      return c.json({ error: 'Passkey setup expired. Try again.' }, 400);
    }
    try {
      const { rpId, origin } = webauthnContext(c);
      const result = verifyRegistration({
        attestationObject: base64urlToBytes(formField(body, 'attestationObject')),
        clientDataJSON: base64urlToBytes(formField(body, 'clientDataJSON')),
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
      });
      const label = cleanText(formField(body, 'label'), 64) || 'Passkey';
      createPasskey(db, { ...result, label });
      rotateSession(c);
      clearShortCookie(c, WEBAUTHN_COOKIE, '/admin');
      return c.json({ ok: true, redirect: '/admin?ok=1#security' });
    } catch (error) {
      clearShortCookie(c, WEBAUTHN_COOKIE, '/admin');
      if (error instanceof WebAuthnError) return c.json({ error: error.message }, 400);
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        return c.json({ error: 'This passkey is already registered.' }, 400);
      }
      throw error;
    }
  });

  app.post('/admin/passkeys/:id/delete', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const ip = clientIp(c);
    if (passwordLimiter.isBlocked(ip)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Too many attempts. Try again later.'));
    }
    passwordLimiter.record(ip);
    if (!(await verifyPasswordAsync(formField(body, 'currentPassword'), auth.passwordHash, auth.passwordSalt))) {
      return c.redirect('/admin?error=' + encodeURIComponent('Current password is incorrect'));
    }
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isInteger(id) && id > 0 && getPasskey(db, id) !== undefined) {
      deletePasskey(db, id);
      rotateSession(c);
    }
    passwordLimiter.reset(ip);
    return c.redirect('/admin?ok=1#security');
  });

  /* --------------------------------- admin ------------------------------- */

  app.get('/admin', (c) => {
    const error = c.req.query('error');
    const pgpKey = getPgpKey(db);
    let pgpWkd: Array<{ email: string; hash: string; domain: string }> = [];
    if (pgpKey !== null) {
      try {
        pgpWkd = wkdEntries(parseArmoredPublicKey(pgpKey).emails);
      } catch {
        pgpWkd = [];
      }
    }
    return c.html(
      renderAdminPage({
        profile: getProfile(db),
        links: listLinks(db),
        theme: getTheme(db),
        linkSettings: getLinkSettings(db),
        entity: getEntity(db),
        pgpKey: pgpKey ?? '',
        pgpWkd,
        csrfToken: ensureCsrf(c),
        saved: c.req.query('ok') !== undefined,
        passwordManagedByEnv: config.adminPassword !== undefined,
        totpEnabled: auth.totpEnabled,
        totpSecret: auth.totpEnabled ? '' : auth.totpSecret,
        passkeys: listPasskeys(db).map((passkey) => ({
          id: passkey.id,
          label: passkey.label,
          createdAt: passkey.createdAt,
          lastUsedAt: passkey.lastUsedAt,
        })),
        baseUrl: requestBaseUrl(c),
        ...(error !== undefined ? { error } : {}),
      }),
    );
  });

  app.post('/admin/profile', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const current = getProfile(db);
    saveProfile(db, {
      name: formField(body, 'name').trim(),
      tagline: formField(body, 'tagline').trim(),
      description: formField(body, 'description').trim(),
      avatarPath: current.avatarPath,
    });
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/identity', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const email = cleanText(formField(body, 'email'), 254);
    const telephone = cleanText(formField(body, 'telephone'), 32);
    if (email.length > 0 && !isEmail(email)) {
      return c.redirect(
        '/admin?error=' + encodeURIComponent('Contact email is not a valid address'),
      );
    }
    if (telephone.length > 0 && !isTelephone(telephone)) {
      return c.redirect(
        '/admin?error=' + encodeURIComponent('Contact phone number is not valid'),
      );
    }
    saveEntity(db, {
      alternateName: cleanText(formField(body, 'alternateName'), 100),
      jobTitle: cleanText(formField(body, 'jobTitle'), 100),
      worksFor: cleanText(formField(body, 'worksFor'), 120),
      alumniOf: parseLines(formField(body, 'alumniOf')),
      knowsAbout: parseLines(formField(body, 'knowsAbout')),
      email,
      telephone,
    });
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/pgp', bodyLimit({ maxSize: PGP_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const raw = formField(body, 'pgpKey');
    if (raw.trim().length === 0) {
      savePgpKey(db, null);
      return c.redirect('/admin?ok=1');
    }
    try {
      const armored = normalizeArmoredKey(raw);
      parseArmoredPublicKey(armored);
      savePgpKey(db, armored);
    } catch (error) {
      const message = error instanceof PgpError ? error.message : 'Invalid public key.';
      return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/theme', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    // The theme form owns the mode, visitor toggle, and text colours; the
    // favicon and background settings are managed by their own routes and must
    // be preserved.
    const current = getTheme(db);
    const mode = formField(body, 'defaultMode');
    const textDark = formField(body, 'textDark').trim();
    const textLight = formField(body, 'textLight').trim();
    const accent = formField(body, 'accentColor').trim();
    saveTheme(db, {
      ...current,
      defaultMode: isThemeMode(mode) ? mode : current.defaultMode,
      visitorToggle: formField(body, 'visitorToggle') === 'on',
      textDark: isHexColor(textDark) ? textDark : current.textDark,
      textLight: isHexColor(textLight) ? textLight : current.textLight,
      accentColor: isHexColor(accent) ? accent : current.accentColor,
    });
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/avatar', bodyLimit({ maxSize: AVATAR_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const file = body['avatar'];
    if (!(file instanceof File)) return c.redirect('/admin?error=No%20file%20uploaded');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = saveImage(bytes, config.uploadsDir);
      const current = getProfile(db);
      saveProfile(db, { ...current, avatarPath: saved.path });
    } catch (error) {
      const message = error instanceof UploadError ? error.message : 'Upload failed.';
      return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/favicon', bodyLimit({ maxSize: IMAGE_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const file = body['favicon'];
    if (!(file instanceof File)) return c.redirect('/admin?error=No%20file%20uploaded');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = saveImage(bytes, config.uploadsDir);
      const theme = getTheme(db);
      deleteUpload(config.uploadsDir, theme.faviconPath);
      saveTheme(db, { ...theme, faviconPath: saved.path });
    } catch (error) {
      const message = error instanceof UploadError ? error.message : 'Upload failed.';
      return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/favicon/remove', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const theme = getTheme(db);
    deleteUpload(config.uploadsDir, theme.faviconPath);
    saveTheme(db, { ...theme, faviconPath: DEFAULT_THEME.faviconPath });
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/ogimage', bodyLimit({ maxSize: IMAGE_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const file = body['ogimage'];
    if (!(file instanceof File)) return c.redirect('/admin?error=No%20file%20uploaded');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = saveImage(bytes, config.uploadsDir);
      const theme = getTheme(db);
      deleteUpload(config.uploadsDir, theme.ogImagePath);
      saveTheme(db, { ...theme, ogImagePath: saved.path });
    } catch (error) {
      const message = error instanceof UploadError ? error.message : 'Upload failed.';
      return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/ogimage/remove', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const theme = getTheme(db);
    deleteUpload(config.uploadsDir, theme.ogImagePath);
    saveTheme(db, { ...theme, ogImagePath: null });
    return c.redirect('/admin?ok=1');
  });

  // Link-icon upload: returns the new path as JSON so the admin JS can fill the
  // icon path field. The previous icon is NOT deleted — two links may share one
  // uploaded icon, so replacing one must not break the other.
  app.post('/admin/icon', bodyLimit({ maxSize: IMAGE_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const file = body['icon'];
    if (!(file instanceof File)) return c.json({ error: 'No file uploaded' }, 400);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = saveImage(bytes, config.uploadsDir);
      return c.json({ path: saved.path });
    } catch (error) {
      const message = error instanceof UploadError ? error.message : 'Upload failed.';
      return c.json({ error: message }, 400);
    }
  });

  app.post('/admin/background', bodyLimit({ maxSize: BACKGROUND_BODY_LIMIT }), async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const slot = themeSlot(formField(body, 'theme'));
    if (slot === undefined) {
      return c.redirect('/admin?error=' + encodeURIComponent('Unknown colour scheme'));
    }
    const file = body['background'];
    if (!(file instanceof File)) return c.redirect('/admin?error=No%20file%20uploaded');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = saveImage(bytes, config.uploadsDir, MAX_BACKGROUND_BYTES);
      const theme = getTheme(db);
      const current = slot === 'dark' ? theme.backgroundImageDark : theme.backgroundImageLight;
      deleteUpload(config.uploadsDir, current.imagePath);
      saveTheme(db, withBackground(theme, slot, { ...current, imagePath: saved.path }));
    } catch (error) {
      const message = error instanceof UploadError ? error.message : 'Upload failed.';
      return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/background/remove', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const slot = themeSlot(formField(body, 'theme'));
    if (slot === undefined) {
      return c.redirect('/admin?error=' + encodeURIComponent('Unknown colour scheme'));
    }
    const theme = getTheme(db);
    const current = slot === 'dark' ? theme.backgroundImageDark : theme.backgroundImageLight;
    deleteUpload(config.uploadsDir, current.imagePath);
    saveTheme(db, withBackground(theme, slot, { ...current, imagePath: null }));
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/background/options', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const slot = themeSlot(formField(body, 'theme'));
    if (slot === undefined) {
      return c.redirect('/admin?error=' + encodeURIComponent('Unknown colour scheme'));
    }
    const size = formField(body, 'backgroundSize');
    const position = formField(body, 'backgroundPosition');
    const attachment = formField(body, 'backgroundAttachment');
    if (!isBackgroundSize(size) || !isBackgroundPosition(position) || !isBackgroundAttachment(attachment)) {
      return c.redirect('/admin?error=' + encodeURIComponent('Invalid background option'));
    }
    const repeat = formField(body, 'backgroundRepeat') === 'on' ? 'repeat' : 'no-repeat';
    const theme = getTheme(db);
    const current = slot === 'dark' ? theme.backgroundImageDark : theme.backgroundImageLight;
    const opacity = Number.parseInt(formField(body, 'backgroundOpacity'), 10);
    const color = formField(body, 'backgroundColor').trim();
    const updated: BackgroundSettings = {
      ...current,
      size,
      position,
      repeat,
      attachment,
      opacity: isOpacity(opacity) ? opacity : current.opacity,
      color: formField(body, 'backgroundColorEnabled') === 'on' && isHexColor(color) ? color : null,
    };
    saveTheme(db, withBackground(theme, slot, updated));
    return c.redirect('/admin?ok=1');
  });

  /**
   * Live availability check for the link editor. Format, reserved paths, and
   * uniqueness are all decided here so the browser never has to duplicate the
   * rules; the save route repeats them as the authoritative gate.
   */
  app.get('/admin/shortlink/check', (c) => {
    const slug = normalizeShortlink(c.req.query('slug') ?? '');
    const id = Number.parseInt(c.req.query('id') ?? '', 10);
    const currentId = Number.isInteger(id) && id > 0 ? id : undefined;
    const problem = shortlinkProblem(slug);
    if (problem === 'reserved') {
      return c.json({ slug, available: false, error: 'That short link is reserved.' });
    }
    if (problem === 'format') {
      return c.json({
        slug,
        available: false,
        error: `Use 1-${MAX_SHORTLINK_LENGTH} lowercase letters, numbers, or hyphens.`,
      });
    }
    const owner = slug.length > 0 ? getLinkByShortlink(db, slug) : undefined;
    if (owner !== undefined && owner.id !== currentId) {
      return c.json({ slug, available: false, error: 'That short link is already in use.' });
    }
    return c.json({ slug, available: true });
  });

  app.post('/admin/links/options', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    saveLinkSettings(db, {
      showHoverInfo: formField(body, 'showHoverInfo') === 'on',
      openInNewWindow: formField(body, 'openInNewWindow') === 'on',
    });
    return c.redirect('/admin?ok=1#links');
  });

  app.post('/admin/links', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const link = parseLinkForm(body);
    if (!isHttpUrl(link.url)) {
      return c.redirect('/admin?error=' + encodeURIComponent('URL must start with http:// or https://'));
    }
    if (link.iconType === 'image' && !isSafeAssetRef(link.iconValue)) {
      return c.redirect(
        '/admin?error=' + encodeURIComponent('Icon image must be a local /assets/ path'),
      );
    }

    const id = Number.parseInt(formField(body, 'id'), 10);
    const currentId = Number.isInteger(id) && id > 0 ? id : undefined;

    const problem = shortlinkProblem(link.shortlink ?? '');
    if (problem === 'reserved') {
      return c.redirect('/admin?error=' + encodeURIComponent('That short link is reserved.'));
    }
    if (problem === 'format') {
      return c.redirect(
        '/admin?error=' +
          encodeURIComponent(
            `Short links must be 1-${MAX_SHORTLINK_LENGTH} lowercase letters, numbers, or hyphens.`,
          ),
      );
    }
    if (link.shortlink !== null) {
      const owner = getLinkByShortlink(db, link.shortlink);
      if (owner !== undefined && owner.id !== currentId) {
        return c.redirect(
          '/admin?error=' + encodeURIComponent('That short link is already in use.'),
        );
      }
    }

    try {
      if (currentId !== undefined) {
        updateLink(db, currentId, link);
      } else {
        createLink(db, link);
      }
    } catch (error) {
      // The unique index is the backstop for a race with another save.
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        return c.redirect(
          '/admin?error=' + encodeURIComponent('That short link is already in use.'),
        );
      }
      throw error;
    }
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/links/:id/delete', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isInteger(id) && id > 0) deleteLink(db, id);
    return c.redirect('/admin?ok=1');
  });

  app.post('/admin/links/reorder', formLimit, async (c) => {
    const body = await c.req.parseBody();
    if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

    const known = new Set(listLinks(db).map((link) => link.id));
    const ids = formField(body, 'order')
      .split(',')
      .map((value) => Number.parseInt(value, 10))
      .filter((id) => Number.isInteger(id) && known.has(id));
    const unique = new Set(ids);
    if (ids.length === known.size && unique.size === ids.length) reorderLinks(db, ids);
    return c.redirect('/admin?ok=1');
  });

  /* ------------------------------- backup -------------------------------- */

  app.get('/admin/backup', (c) => {
    const archive = buildBackup(db, config.uploadsDir);
    const filename = `profile-page-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
    c.header('Content-Type', 'application/gzip');
    c.header('Content-Disposition', `attachment; filename="${filename}"`);
    c.header('Content-Length', String(archive.length));
    return c.body(new Uint8Array(archive));
  });

  app.post(
    '/admin/restore',
    bodyLimit({ maxSize: MAX_ARCHIVE_BYTES + 1024 * 1024 }),
    async (c) => {
      const body = await c.req.parseBody();
      if (!csrfOk(c, formField(body, 'csrf'))) return c.text('Invalid CSRF token', 403);

      const file = body['archive'];
      if (!(file instanceof File)) return c.redirect('/admin?error=No%20archive%20uploaded');
      try {
        const bytes = Buffer.from(await file.arrayBuffer());
        restoreBackup(db, config.uploadsDir, bytes);
      } catch (error) {
        const message = error instanceof BackupError ? error.message : 'Restore failed.';
        return c.redirect(`/admin?error=${encodeURIComponent(message)}`);
      }
      return c.redirect('/admin?ok=1');
    },
  );

  /* ------------------------------ short links ---------------------------- */

  // Active short links redirect at the site root. Registered just before the
  // root-file route so a real route (e.g. /admin) always wins, and a slug that
  // does not belong to a link falls through to the next match. A 302 (not 301)
  // is deliberate: the owner may edit or clear the slug, and a cached permanent
  // redirect would keep pointing at the old target.
  app.get('/:slug', async (c, next) => {
    const slug = normalizeShortlink(c.req.param('slug'));
    if (slug.length === 0 || shortlinkProblem(slug) !== null) {
      await next();
      return;
    }
    const link = getLinkByShortlink(db, slug);
    if (link === undefined || !isHttpUrl(link.url)) {
      await next();
      return;
    }
    c.header('Cache-Control', 'no-store');
    // `isHttpUrl` above guarantees the parse succeeds; toString() normalises
    // any non-ASCII characters before they reach the Location header.
    return c.redirect(new URL(link.url).toString(), 302);
  });

  /* ------------------------- site verification --------------------------- */

  // Owner-provided root files (Google/Bing/Yandex site verification, etc.) live
  // in DATA_DIR/root and are served at the site root. DATA_DIR is gitignored, so
  // the tokens are never committed; only safe text-ish filenames are served.
  // Registered last so it never shadows a real route (e.g. /admin, /login).
  app.get('/:file', async (c) => {
    const file = c.req.param('file');
    if (!ROOT_FILE.test(file)) return c.notFound();
    try {
      const contents = await readFile(join(config.dataDir, 'root', file));
      return c.body(contents, 200, { 'Content-Type': rootFileMime(file) });
    } catch {
      return c.notFound();
    }
  });

  /* -------------------------------- assets ------------------------------- */

  // Assets are unversioned (no content hash in the URL), so force revalidation
  // — otherwise a browser can keep serving a stale admin.js/theme.js after a
  // deploy and new buttons/behaviour silently do nothing.
  app.use('/assets/*', async (c, next) => {
    c.header('Cache-Control', 'no-cache');
    await next();
  });

  // Uploaded files first: /assets/uploads/... -> <DATA_DIR>/uploads/...
  app.use('/assets/uploads/*', async (c, next) => {
    if (!isSafeAssetPath(c.req.path)) return c.notFound();
    await next();
  });
  app.use(
    '/assets/uploads/*',
    serveStatic({
      root: config.dataDir,
      rewriteRequestPath: (path) => path.replace(/^\/assets/, ''),
    }),
  );

  // Bundled assets: /assets/css/... -> <publicDir>/css/...
  app.use(
    '/assets/*',
    serveStatic({
      root: publicDir,
      rewriteRequestPath: (path) => path.replace(/^\/assets/, ''),
    }),
  );

  return app;
}
