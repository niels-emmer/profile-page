import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUri,
  totpCode,
  totpCodeForStep,
  verifyTotp,
} from '../src/totp.ts';

// RFC 6238 Appendix B: ASCII secret "12345678901234567890", SHA-1.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('base32 round-trips bytes and rejects invalid characters', () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  assert.equal(base32Encode(Buffer.from('12345678901234567890')), RFC_SECRET);
  assert.throws(() => base32Decode('not-base32!'));
});

test('generateTotpSecret is 32 base32 characters decoding to 20 bytes', () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
});

test('TOTP matches the RFC 6238 SHA-1 test vectors', () => {
  const vectors: Array<[number, string]> = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(totpCodeForStep(RFC_SECRET, Math.floor(seconds / 30)), expected);
  }
  assert.equal(totpCode(RFC_SECRET, 59 * 1000), '287082');
});

test('verifyTotp accepts the current code and the ±1 step window', () => {
  const now = 1111111109 * 1000;
  const current = totpCode(RFC_SECRET, now);
  assert.deepEqual(verifyTotp(RFC_SECRET, current, now, -1).ok, true);
  const previous = totpCode(RFC_SECRET, now - 30 * 1000);
  assert.equal(verifyTotp(RFC_SECRET, previous, now, -1).ok, true);
  const next = totpCode(RFC_SECRET, now + 30 * 1000);
  assert.equal(verifyTotp(RFC_SECRET, next, now, -1).ok, true);
  const tooFar = totpCode(RFC_SECRET, now - 60 * 1000);
  assert.equal(verifyTotp(RFC_SECRET, tooFar, now, -1).ok, false);
});

test('verifyTotp rejects a replayed step and malformed codes', () => {
  const now = 1111111109 * 1000;
  const step = Math.floor(now / 1000 / 30);
  const code = totpCode(RFC_SECRET, now);
  const first = verifyTotp(RFC_SECRET, code, now, -1);
  assert.equal(first.ok, true);
  assert.equal(first.step, step);
  assert.equal(verifyTotp(RFC_SECRET, code, now, first.step).ok, false);
  assert.equal(verifyTotp(RFC_SECRET, '12345', now, -1).ok, false);
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', now, -1).ok, false);
  assert.equal(verifyTotp('', code, now, -1).ok, false);
});

test('otpauthUri carries the standard TOTP parameters', () => {
  const uri = otpauthUri('ABCDEF', 'example.com');
  assert.ok(uri.startsWith('otpauth://totp/profile-page%3Aexample.com?'));
  const params = new URLSearchParams(uri.split('?')[1] ?? '');
  assert.equal(params.get('secret'), 'ABCDEF');
  assert.equal(params.get('issuer'), 'profile-page');
  assert.equal(params.get('algorithm'), 'SHA1');
  assert.equal(params.get('digits'), '6');
  assert.equal(params.get('period'), '30');
});
