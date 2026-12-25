import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/** The retired well-known bootstrap password; never acceptable as a configured password. */
export const RETIRED_BOOTSTRAP_PASSWORD = 'changeme';

export interface Config {
  port: number;
  dataDir: string;
  dbPath: string;
  uploadsDir: string;
  /** Password from the environment, or undefined to generate one on first run. */
  adminPassword: string | undefined;
  /** Session secret from the environment, or undefined to generate and persist one. */
  sessionSecret: string | undefined;
  secureCookies: boolean;
  baseUrl: string | undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env.DATA_DIR ?? './data');
  const uploadsDir = resolve(dataDir, 'uploads');
  mkdirSync(uploadsDir, { recursive: true });
  const production = env.NODE_ENV === 'production';
  const adminPassword = nonEmpty(env.ADMIN_PASSWORD);
  if (adminPassword === RETIRED_BOOTSTRAP_PASSWORD) {
    throw new Error(`ADMIN_PASSWORD must not be the retired default "${RETIRED_BOOTSTRAP_PASSWORD}"`);
  }

  return {
    port: parsePort(env.PORT),
    dataDir,
    dbPath: resolve(dataDir, 'profile.db'),
    uploadsDir,
    adminPassword,
    sessionSecret: nonEmpty(env.SESSION_SECRET),
    // Secure by default in production (the container sets NODE_ENV=production);
    // local development over plain HTTP opts out explicitly.
    secureCookies: env.SECURE_COOKIES !== undefined ? env.SECURE_COOKIES === 'true' : production,
    baseUrl: parseBaseUrl(nonEmpty(env.BASE_URL), production),
  };
}

/** A public origin with no path: required in production so request headers are not trusted. */
function parseBaseUrl(value: string | undefined, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) {
      throw new Error(
        'BASE_URL is required when NODE_ENV=production: set it to your public origin (e.g. https://example.com)',
      );
    }
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid BASE_URL: ${value}`);
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    (url.pathname !== '/' && url.pathname !== '')
  ) {
    throw new Error(`Invalid BASE_URL: ${value}`);
  }
  return url.origin;
}

function parsePort(value: string | undefined): number {
  const raw = value ?? '3000';
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid PORT: ${raw}`);
  const port = Number.parseInt(raw, 10);
  if (port < 1 || port > 65535) throw new Error(`Invalid PORT: ${raw}`);
  return port;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}
