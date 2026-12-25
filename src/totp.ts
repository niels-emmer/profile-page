/**
 * Dependency-free TOTP (RFC 6238) for authenticator apps.
 *
 * SHA-1, 6 digits, 30-second step, ±1 step window, with replay protection via
 * the last accepted time step. Secrets are RFC 4648 base32 (what every
 * authenticator app expects). No runtime dependency (invariants.md #1).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(value >>> bits) & 0x1f];
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  return output;
}

export function base32Decode(input: string): Uint8Array {
  const normalized = input.toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(output);
}

/** A fresh 160-bit secret, base32-encoded (32 characters, no padding). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** HOTP code for a time-step counter (RFC 4226 dynamic truncation). */
export function totpCodeForStep(secret: string, step: number): string {
  const key = Buffer.from(base32Decode(secret));
  if (key.length === 0) throw new Error('Empty TOTP secret');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/** Current TOTP code for `now` (milliseconds since the epoch). */
export function totpCode(secret: string, now: number = Date.now()): string {
  return totpCodeForStep(secret, Math.floor(now / 1000 / TOTP_STEP_SECONDS));
}

export interface TotpVerification {
  ok: boolean;
  /** The matched time step, or -1 when no code matched. */
  step: number;
}

/**
 * Verify a 6-digit code within ±`TOTP_WINDOW` steps of `now`. A step that is
 * not greater than `lastAcceptedStep` is rejected, so a captured code cannot be
 * replayed. The match is constant-time per candidate.
 */
export function verifyTotp(
  secret: string,
  code: string,
  now: number,
  lastAcceptedStep: number,
): TotpVerification {
  const candidate = code.trim();
  if (!/^\d{6}$/.test(candidate) || secret.length === 0) return { ok: false, step: -1 };
  let key: Buffer;
  try {
    key = Buffer.from(base32Decode(secret));
  } catch {
    return { ok: false, step: -1 };
  }
  if (key.length === 0) return { ok: false, step: -1 };
  const current = Math.floor(now / 1000 / TOTP_STEP_SECONDS);
  const candidateBytes = Buffer.from(candidate, 'utf8');
  for (const offset of [0, -1, 1]) {
    const step = current + offset;
    if (step <= lastAcceptedStep) continue;
    const expectedBytes = Buffer.from(totpCodeForStep(secret, step), 'utf8');
    if (timingSafeEqual(candidateBytes, expectedBytes)) return { ok: true, step };
  }
  return { ok: false, step: -1 };
}

/** The otpauth:// URI an authenticator app scans. */
export function otpauthUri(
  secret: string,
  account: string,
  issuer = 'profile-page',
): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
