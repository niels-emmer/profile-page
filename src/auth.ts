import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { RETIRED_BOOTSTRAP_PASSWORD, type Config } from './config.ts';
import { getAuth, saveAuth, type AuthRecord } from './db.ts';

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE = 'session';
export const CSRF_COOKIE = 'csrf';
export const SESSION_TTL_SECONDS = SESSION_TTL_MS / 1000;

const scryptAsync = promisify(scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

/* ------------------------------ passwords ------------------------------ */

export function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== SCRYPT_KEYLEN) return false;
  const candidate = Buffer.from(hashPassword(password, salt), 'hex');
  return timingSafeEqual(candidate, expected);
}

/** Async password hashing so the request event loop is not blocked while scrypt runs. */
export async function hashPasswordAsync(password: string, salt: string): Promise<string> {
  return (await scryptAsync(password, salt, SCRYPT_KEYLEN)).toString('hex');
}

/** Async verification (same format as `verifyPassword`), off the event loop. */
export async function verifyPasswordAsync(
  password: string,
  hash: string,
  salt: string,
): Promise<boolean> {
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== SCRYPT_KEYLEN) return false;
  const candidate = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  return timingSafeEqual(candidate, expected);
}

/* ------------------------------- sessions ------------------------------ */

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Token format: `<expiry-ms>.<hmac-sha256-hex>`. */
export function createSessionToken(secret: string, now: number = Date.now()): string {
  const expiry = String(now + SESSION_TTL_MS);
  return `${expiry}.${sign(secret, expiry)}`;
}

export function verifySessionToken(secret: string, token: string, now: number = Date.now()): boolean {
  const separator = token.indexOf('.');
  if (separator <= 0) return false;
  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = sign(secret, payload);
  if (signature.length !== expected.length) return false;
  const provided = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (provided.length !== expectedBytes.length) return false;
  if (!timingSafeEqual(provided, expectedBytes)) return false;
  const expiry = Number.parseInt(payload, 10);
  return Number.isFinite(expiry) && expiry > now;
}

/* --------------------------- expiring tokens --------------------------- */

/** Default lifetime for a pending-login or WebAuthn challenge token. */
export const AUTH_TOKEN_TTL_MS = 5 * 60 * 1000;

/**
 * A short-lived HMAC token `kind.expiry.payload.signature`. Used for the
 * password-verified pending-login cookie and WebAuthn challenge cookies, so
 * both are stateless and tamper-evident.
 */
export function createAuthToken(
  secret: string,
  kind: string,
  payload = '',
  ttlMs: number = AUTH_TOKEN_TTL_MS,
  now: number = Date.now(),
): string {
  const expiry = String(now + ttlMs);
  const signature = sign(secret, `${kind}:${expiry}:${payload}`);
  return `${kind}.${expiry}.${payload}.${signature}`;
}

/** Verify a token from `createAuthToken`; returns its payload or undefined. */
export function verifyAuthToken(
  secret: string,
  token: string,
  kind: string,
  now: number = Date.now(),
): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 4) return undefined;
  const [tokenKind, expiryRaw, payload, signature] = parts as [string, string, string, string];
  if (tokenKind !== kind) return undefined;
  const expected = sign(secret, `${tokenKind}:${expiryRaw}:${payload}`);
  if (signature.length !== expected.length) return undefined;
  const provided = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (provided.length !== expectedBytes.length) return undefined;
  if (!timingSafeEqual(provided, expectedBytes)) return undefined;
  const expiry = Number.parseInt(expiryRaw, 10);
  if (!Number.isFinite(expiry) || expiry <= now) return undefined;
  return payload;
}

/* --------------------------------- CSRF -------------------------------- */

export function generateCsrfToken(): string {
  return randomBytes(32).toString('hex');
}

export function csrfMatches(cookieToken: string | undefined, formToken: string): boolean {
  if (cookieToken === undefined || formToken.length === 0) return false;
  const a = Buffer.from(cookieToken);
  const b = Buffer.from(formToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ------------------------------ rate limit ----------------------------- */

/**
 * Sliding-window limiter: at most `max` events per `windowMs` per key, with a
 * bounded number of keys so a flood of distinct client addresses cannot grow
 * the map without limit.
 */
export class RateLimiter {
  #events = new Map<string, number[]>();
  #max: number;
  #windowMs: number;
  #maxKeys: number;

  constructor(max = 5, windowMs = 15 * 60 * 1000, maxKeys = 10_000) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#maxKeys = maxKeys;
  }

  isBlocked(key: string, now: number = Date.now()): boolean {
    return this.#prune(key, now).length >= this.#max;
  }

  record(key: string, now: number = Date.now()): void {
    const events = this.#prune(key, now);
    events.push(now);
    this.#events.set(key, events);
    if (this.#events.size > this.#maxKeys) this.#sweep(now);
  }

  reset(key: string): void {
    this.#events.delete(key);
  }

  /** Drop expired keys globally and evict the oldest keys above the size cap. */
  #sweep(now: number): void {
    for (const [key, events] of this.#events) {
      const live = events.filter((at) => now - at < this.#windowMs);
      if (live.length === 0) this.#events.delete(key);
      else if (live.length !== events.length) this.#events.set(key, live);
    }
    // Trim below the cap (not exactly to it) so a sustained flood does not
    // trigger a full-map sweep on every subsequent request.
    const target = Math.max(1, Math.floor(this.#maxKeys * 0.9));
    while (this.#events.size > target) {
      const oldest = this.#events.keys().next().value;
      if (oldest === undefined) break;
      this.#events.delete(oldest);
    }
  }

  #prune(key: string, now: number): number[] {
    const events = (this.#events.get(key) ?? []).filter((at) => now - at < this.#windowMs);
    if (events.length === 0) this.#events.delete(key);
    else this.#events.set(key, events);
    return events;
  }
}

/* ------------------------------- bootstrap ----------------------------- */

export interface EnsureAuthOptions {
  /** Where to report a freshly generated bootstrap password (defaults to console). */
  log?: (line: string) => void;
}

/** A random one-time password used until the owner sets their own. */
export function generateBootstrapPassword(): string {
  return randomBytes(18).toString('base64url');
}

/**
 * Ensure an auth record exists and matches the configured password.
 *
 * - `ADMIN_PASSWORD` (if set) wins: the stored hash is re-derived whenever it
 *   changes. Not set by default — the password is managed from the UI.
 * - Otherwise a fresh install generates a random one-time bootstrap password,
 *   prints it once, and forces the user to pick their own on first login.
 * - `SESSION_SECRET` wins over the stored secret; otherwise one is generated.
 */
export function ensureAuth(db: DatabaseSync, config: Config, options: EnsureAuthOptions = {}): AuthRecord {
  const log = options.log ?? ((line: string) => console.log(line));
  const existing = getAuth(db);
  const sessionSecret =
    config.sessionSecret ?? existing?.sessionSecret ?? randomBytes(32).toString('hex');
  const freshState = {
    totpSecret: '',
    totpEnabled: false,
    totpLastStep: -1,
    mustChangePassword: false,
  };

  if (config.adminPassword !== undefined) {
    const unchanged =
      existing !== undefined &&
      verifyPassword(config.adminPassword, existing.passwordHash, existing.passwordSalt);
    if (!unchanged) {
      const salt = randomBytes(16).toString('hex');
      // Rotate the session secret so sessions issued under the old password
      // are invalidated. Enrolled factors are preserved.
      const rotatedSecret = config.sessionSecret ?? randomBytes(32).toString('hex');
      saveAuth(db, {
        ...freshState,
        ...existing,
        mustChangePassword: false,
        passwordHash: hashPassword(config.adminPassword, salt),
        passwordSalt: salt,
        sessionSecret: rotatedSecret,
      });
    } else if (existing.sessionSecret !== sessionSecret || existing.mustChangePassword) {
      saveAuth(db, { ...existing, sessionSecret, mustChangePassword: false });
    }
  } else if (existing === undefined) {
    const salt = randomBytes(16).toString('hex');
    const bootstrapPassword = generateBootstrapPassword();
    saveAuth(db, {
      ...freshState,
      passwordHash: hashPassword(bootstrapPassword, salt),
      passwordSalt: salt,
      sessionSecret,
      mustChangePassword: true,
    });
    log(`Generated initial admin password: ${bootstrapPassword}`);
    log('Sign in at /admin and choose your own password when prompted.');
  } else {
    // Existing install that is still on the removed 'changeme' bootstrap moves
    // into the forced-change flow on this first boot after upgrading.
    const legacyDefault =
      !existing.mustChangePassword &&
      verifyPassword(RETIRED_BOOTSTRAP_PASSWORD, existing.passwordHash, existing.passwordSalt);
    const mustChangePassword = existing.mustChangePassword || legacyDefault;
    if (existing.sessionSecret !== sessionSecret || mustChangePassword !== existing.mustChangePassword) {
      saveAuth(db, { ...existing, sessionSecret, mustChangePassword });
    }
  }

  const record = getAuth(db);
  if (record === undefined) throw new Error('Failed to initialise auth record');
  return record;
}
