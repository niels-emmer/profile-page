import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.ts';
import { ensureAuth } from '../src/auth.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { ensureSeeded, openDatabase } from '../src/db.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export interface TestApp {
  app: ReturnType<typeof createApp>;
  config: Config;
  db: DatabaseSync;
  /** Password generated on a fresh install without ADMIN_PASSWORD, if any. */
  bootstrapPassword?: string;
  cleanup: () => void;
}

/**
 * Boot an isolated app backed by a throwaway SQLite database. Seeded with the
 * default demo profile unless `seed: false` is passed.
 */
export function makeTestApp(
  options: {
    password?: string;
    secureCookies?: boolean;
    seed?: boolean;
    /** Omit ADMIN_PASSWORD so ensureAuth generates a bootstrap password. */
    noEnvPassword?: boolean;
    /** Set BASE_URL for the app under test. */
    baseUrl?: string;
  } = {},
): TestApp {
  const dir = mkdtempSync(join(tmpdir(), 'pp-test-'));
  const config = loadConfig({
    DATA_DIR: dir,
    ADMIN_PASSWORD:
      options.noEnvPassword === true ? undefined : (options.password ?? 'test-password'),
    SECURE_COOKIES: options.secureCookies === true ? 'true' : 'false',
    BASE_URL: options.baseUrl,
  });
  const db = openDatabase(config);
  if (options.seed !== false) ensureSeeded(db);
  const logs: string[] = [];
  const auth = ensureAuth(db, config, { log: (line) => logs.push(line) });
  const bootstrapLog = logs.find((line) => line.startsWith('Generated initial admin password: '));
  const bootstrapPassword = bootstrapLog?.slice('Generated initial admin password: '.length);
  const app = createApp({ config, db, auth, publicDir: PUBLIC_DIR });
  return {
    app,
    config,
    db,
    ...(bootstrapPassword !== undefined ? { bootstrapPassword } : {}),
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function cookiesFrom(res: Response): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const header of res.headers.getSetCookie()) {
    const pair = header.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq > 0) jar[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return jar;
}

export function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ');
}

export function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' };

/** Fetch the login page, then submit the password. Returns the session cookie. */
export async function login(
  app: TestApp['app'],
  password = 'test-password',
): Promise<{ csrf: string; session: string; response: Response }> {
  const page = await app.request('/login');
  const jar = cookiesFrom(page);
  const csrf = jar['csrf'] ?? '';
  const response = await app.request('/login', {
    method: 'POST',
    headers: { cookie: cookieHeader(jar), ...FORM_HEADERS },
    body: formBody({ csrf, password }),
  });
  return { csrf, session: cookiesFrom(response)['session'] ?? '', response };
}

export { FORM_HEADERS };

function crc24(data: Uint8Array): number {
  let crc = 0xb704ce;
  for (const byte of data) {
    crc ^= byte << 16;
    for (let i = 0; i < 8; i++) {
      crc <<= 1;
      if ((crc & 0x1000000) !== 0) crc ^= 0x1864cfb;
    }
  }
  return crc & 0xffffff;
}

/** New-format OpenPGP packet with a plain (non-partial) length header. */
function pgpPacket(tag: number, body: Uint8Array): Uint8Array {
  const length = body.length;
  const header: number[] = [0xc0 | tag];
  if (length < 192) {
    header.push(length);
  } else if (length < 8384) {
    const adjusted = length - 192;
    header.push((adjusted >> 8) + 192, adjusted & 0xff);
  } else {
    header.push(
      255,
      (length >>> 24) & 0xff,
      (length >>> 16) & 0xff,
      (length >>> 8) & 0xff,
      length & 0xff,
    );
  }
  return Uint8Array.from([...header, ...body]);
}

/** Wrap raw OpenPGP packets in ASCII armor with the RFC 4880 CRC24 checksum. */
export function armorBlock(kind: string, binary: Uint8Array): string {
  const base64 = Buffer.from(binary).toString('base64');
  const lines = base64.match(/.{1,64}/g) ?? [];
  const crc = crc24(binary);
  const checksum = Buffer.from([(crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff]).toString(
    'base64',
  );
  return [
    `-----BEGIN PGP ${kind}-----`,
    '',
    ...lines,
    `=${checksum}`,
    `-----END PGP ${kind}-----`,
    '',
  ].join('\n');
}

/**
 * A minimal, self-contained OpenPGP public key for tests: one Public-Key
 * packet (v4) followed by one User ID packet per email address.
 */
export function makeTestPublicKey(
  email = 'test@example.com',
  extraEmails: string[] = [],
): { armored: string; binary: Uint8Array } {
  const publicKeyBody = Uint8Array.from([
    4, 0x00, 0x00, 0x00, 0x00, 1, 0x00, 0x01, 0x03, 0x01, 0x00, 0x01,
  ]);
  const userIds = [email, ...extraEmails].map((address) =>
    Uint8Array.from(Buffer.from(`Test User <${address}>`, 'utf8')),
  );
  const parts = [pgpPacket(6, publicKeyBody), ...userIds.map((body) => pgpPacket(13, body))];
  const binary = Uint8Array.from(parts.flatMap((part) => [...part]));
  return { armored: armorBlock('PUBLIC KEY BLOCK', binary), binary };
}
