import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PgpError,
  normalizeArmoredKey,
  parseArmoredPublicKey,
  wkdEntries,
  wkdHashForEmail,
} from '../src/pgp.ts';
import { armorBlock, makeTestPublicKey } from './helpers.ts';

test('wkdHashForEmail matches the draft example and lower-cases ASCII only', () => {
  assert.equal(wkdHashForEmail('Joe.Doe@Example.ORG'), 'iy9q119eutrkn8s1mk4r39qejnbu3n5q');
  assert.equal(wkdHashForEmail('joe.doe@example.org'), 'iy9q119eutrkn8s1mk4r39qejnbu3n5q');
  assert.equal(wkdHashForEmail('no-at-sign'), undefined);
  // Non-ASCII letters are not folded, so Ä and ä hash differently.
  assert.notEqual(wkdHashForEmail('Älice@example.org'), wkdHashForEmail('älice@example.org'));
});

test('parseArmoredPublicKey accepts a public key and extracts User ID emails', () => {
  const { armored, binary } = makeTestPublicKey('Test.User@Example.com');
  const parsed = parseArmoredPublicKey(armored);
  assert.deepEqual(parsed.emails, ['test.user@example.com']);
  assert.deepEqual(parsed.binary, binary);
});

test('parseArmoredPublicKey collects every User ID email', () => {
  const { armored } = makeTestPublicKey('one@example.com', ['two@example.org']);
  assert.deepEqual(parseArmoredPublicKey(armored).emails, [
    'one@example.com',
    'two@example.org',
  ]);
});

test('parseArmoredPublicKey rejects private key blocks', () => {
  const { binary } = makeTestPublicKey();
  assert.throws(() => parseArmoredPublicKey(armorBlock('PRIVATE KEY BLOCK', binary)), PgpError);
});

test('parseArmoredPublicKey requires a User ID with an email address', () => {
  assert.throws(() => parseArmoredPublicKey(makeTestPublicKey('Name Only').armored), /email/);
});

test('parseArmoredPublicKey rejects excessively many packets', () => {
  const header = [0xc0 | 6, 3, 4, 0, 0];
  const packets = Array.from({ length: 1100 }, () => [0xc0 | 13, 0]).flat();
  const armored = armorBlock('PUBLIC KEY BLOCK', Uint8Array.from([...header, ...packets]));
  assert.throws(() => parseArmoredPublicKey(armored), /too many packets/);
});

test('parseArmoredPublicKey rejects malformed or non-public-key armor', () => {
  assert.throws(() => parseArmoredPublicKey(''), PgpError);
  assert.throws(() => parseArmoredPublicKey('not a key'), PgpError);
  assert.throws(
    () => parseArmoredPublicKey('-----BEGIN PGP MESSAGE-----\n\nAAAA\n-----END PGP MESSAGE-----'),
    PgpError,
  );
  const { armored } = makeTestPublicKey();
  // A block that only contains a User ID packet (tag 13) is not a public key.
  const userId = Uint8Array.from(Buffer.from('Test User <test@example.com>', 'utf8'));
  const onlyUid = armorBlock('PUBLIC KEY BLOCK', Uint8Array.from([0xc0 | 13, userId.length, ...userId]));
  assert.throws(() => parseArmoredPublicKey(onlyUid), PgpError);
  // Truncated packet data.
  const truncated = armorBlock(
    'PUBLIC KEY BLOCK',
    Uint8Array.from([0xc0 | 6, 20, 4, 1, 2]),
  );
  assert.throws(() => parseArmoredPublicKey(truncated), PgpError);
  // Wrong armor checksum.
  const badCrc = armored.replace(/^=[A-Za-z0-9+/]{4}$/m, '=AAAA');
  assert.throws(() => parseArmoredPublicKey(badCrc), PgpError);
});

test('wkdEntries derives one lookup per email and lower-cases the domain', () => {
  const entries = wkdEntries(['Joe.Doe@Example.ORG', 'joe.doe@example.org', 'bad']);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.email, 'joe.doe@example.org');
  assert.equal(entries[0]?.domain, 'example.org');
  assert.equal(entries[0]?.hash, 'iy9q119eutrkn8s1mk4r39qejnbu3n5q');
});

test('normalizeArmoredKey normalises line endings and indentation', () => {
  const { armored } = makeTestPublicKey();
  const indented = armored
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\r\n');
  assert.equal(normalizeArmoredKey(`\r\n  ${indented}\r\n`), armored);
  assert.equal(normalizeArmoredKey('   \n  '), '');
});
