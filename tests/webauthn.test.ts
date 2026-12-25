import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import {
  WebAuthnError,
  base64urlToBytes,
  bytesToBase64url,
  coseKeyToJwk,
  decodeCbor,
  verifyAssertion,
  verifyRegistration,
} from '../src/webauthn.ts';
import { buildAuthData, cborEncode, createPasskeyFixture } from './webauthn-helpers.ts';

const RP_ID = 'example.com';
const ORIGIN = 'https://example.com';

function sha256(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}

function clientData(type: string, challenge: string, origin = ORIGIN): string {
  return Buffer.from(JSON.stringify({ type, challenge, origin })).toString('base64url');
}

test('decodeCbor parses maps, arrays, byte strings, and negatives', () => {
  const encoded = cborEncode(
    new Map<unknown, unknown>([
      ['fmt', 'none'],
      ['num', -7],
      ['bytes', new Uint8Array([1, 2, 3])],
      ['list', [1, true, null]],
    ]),
  );
  const decoded = decodeCbor(encoded);
  assert.ok(decoded instanceof Map);
  assert.equal(decoded.get('fmt'), 'none');
  assert.equal(decoded.get('num'), -7);
  const bytes = decoded.get('bytes');
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.throws(() => decodeCbor(Uint8Array.from([0x82, 0x01])), WebAuthnError);
  assert.throws(() => decodeCbor(Uint8Array.from([0x5f])), WebAuthnError);
  // A long chain of CBOR tags must hit the depth limit, not overflow the stack.
  assert.throws(
    () => decodeCbor(Uint8Array.from([...new Array(100).fill(0xc0), 0x00])),
    WebAuthnError,
  );
  // Nested containers are depth-limited too (0x81 = array of one item).
  assert.throws(
    () => decodeCbor(Uint8Array.from([...new Array(20).fill(0x81), 0x00])),
    WebAuthnError,
  );
});

test('verifyRegistration accepts an ES256 passkey and returns its JWK', () => {
  const challenge = bytesToBase64url(randomBytes(32));
  const fixture = createPasskeyFixture(RP_ID, ORIGIN);
  const registered = fixture.register(challenge);
  const result = verifyRegistration({
    attestationObject: base64urlToBytes(registered.attestationObject),
    clientDataJSON: base64urlToBytes(registered.clientDataJSON),
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  });
  assert.equal(result.credentialId, fixture.credentialId);
  assert.equal(result.algorithm, 'ES256');
  const jwk = JSON.parse(result.publicKey) as { kty: string; crv: string };
  assert.equal(jwk.kty, 'EC');
  assert.equal(jwk.crv, 'P-256');
});

test('verifyRegistration rejects wrong challenge, origin, RP ID, and missing UV', () => {
  const challenge = bytesToBase64url(randomBytes(32));
  const fixture = createPasskeyFixture(RP_ID, ORIGIN);
  const registered = fixture.register(challenge);
  const input = {
    attestationObject: base64urlToBytes(registered.attestationObject),
    clientDataJSON: base64urlToBytes(registered.clientDataJSON),
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  };
  assert.throws(
    () => verifyRegistration({ ...input, expectedChallenge: bytesToBase64url(randomBytes(32)) }),
    WebAuthnError,
  );
  assert.throws(
    () => verifyRegistration({ ...input, expectedOrigin: 'https://evil.example' }),
    WebAuthnError,
  );
  assert.throws(
    () => verifyRegistration({ ...input, expectedRpId: 'other.example' }),
    WebAuthnError,
  );

  const noUv = fixture.register(challenge, { flags: 0x41 }); // UP + AT, no UV
  assert.throws(
    () => verifyRegistration({ ...input, attestationObject: base64urlToBytes(noUv.attestationObject) }),
    WebAuthnError,
  );
});

test('verifyAssertion verifies a signature and advances the counter', () => {
  const challenge = bytesToBase64url(randomBytes(32));
  const fixture = createPasskeyFixture(RP_ID, ORIGIN);
  const registered = fixture.register(challenge);
  const reg = verifyRegistration({
    attestationObject: base64urlToBytes(registered.attestationObject),
    clientDataJSON: base64urlToBytes(registered.clientDataJSON),
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  });
  const assertion = fixture.assert(challenge, { counter: 1 });
  const result = verifyAssertion({
    clientDataJSON: base64urlToBytes(assertion.clientDataJSON),
    authenticatorData: base64urlToBytes(assertion.authenticatorData),
    signature: base64urlToBytes(assertion.signature),
    publicKey: reg.publicKey,
    algorithm: reg.algorithm,
    counter: 0,
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  });
  assert.equal(result.counter, 1);
});

test('verifyAssertion rejects tampering, wrong origin, missing UV, and counter regression', () => {
  const challenge = bytesToBase64url(randomBytes(32));
  const fixture = createPasskeyFixture(RP_ID, ORIGIN);
  const registered = fixture.register(challenge);
  const reg = verifyRegistration({
    attestationObject: base64urlToBytes(registered.attestationObject),
    clientDataJSON: base64urlToBytes(registered.clientDataJSON),
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  });
  const assertion = fixture.assert(challenge, { counter: 5 });
  const base = {
    clientDataJSON: base64urlToBytes(assertion.clientDataJSON),
    authenticatorData: base64urlToBytes(assertion.authenticatorData),
    signature: base64urlToBytes(assertion.signature),
    publicKey: reg.publicKey,
    algorithm: reg.algorithm,
    counter: 0,
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRpId: RP_ID,
  };
  assert.equal(verifyAssertion(base).counter, 5);

  const signature = base64urlToBytes(assertion.signature);
  signature[0] = (signature[0] ?? 0) ^ 0xff;
  assert.throws(() => verifyAssertion({ ...base, signature }), WebAuthnError);
  assert.throws(
    () => verifyAssertion({ ...base, expectedOrigin: 'https://evil.example' }),
    WebAuthnError,
  );
  assert.throws(
    () => verifyAssertion({ ...base, expectedChallenge: bytesToBase64url(randomBytes(32)) }),
    WebAuthnError,
  );
  assert.throws(() => verifyAssertion({ ...base, counter: 5 }), WebAuthnError);
  // A stored algorithm that does not match the key type is rejected.
  assert.throws(() => verifyAssertion({ ...base, algorithm: 'RS256' }), WebAuthnError);
  assert.throws(() => verifyAssertion({ ...base, algorithm: 'EdDSA' }), WebAuthnError);

  // UV missing (UP only) is rejected.
  const noUv = fixture.assert(challenge, { counter: 6, flags: 0x01 });
  assert.throws(
    () =>
      verifyAssertion({
        ...base,
        clientDataJSON: base64urlToBytes(noUv.clientDataJSON),
        authenticatorData: base64urlToBytes(noUv.authenticatorData),
        signature: base64urlToBytes(noUv.signature),
      }),
    WebAuthnError,
  );

  // A synced passkey reporting counter 0 is accepted and does not reset the stored counter.
  const synced = fixture.assert(challenge, { counter: 0 });
  assert.equal(
    verifyAssertion({
      ...base,
      clientDataJSON: base64urlToBytes(synced.clientDataJSON),
      authenticatorData: base64urlToBytes(synced.authenticatorData),
      signature: base64urlToBytes(synced.signature),
      counter: 5,
    }).counter,
    5,
  );
});

test('RS256 and EdDSA credentials register and verify', () => {
  const challenge = bytesToBase64url(randomBytes(32));
  const credentialId = bytesToBase64url(randomBytes(16));

  const cases: Array<{
    name: string;
    algorithm: string;
    cose: Map<unknown, unknown>;
    privateKey: KeyObject;
    digest: string | null;
  }> = [];

  {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' }) as { n?: string; e?: string };
    if (jwk.n === undefined || jwk.e === undefined) throw new Error('missing RSA jwk');
    cases.push({
      name: 'RS256',
      algorithm: 'RS256',
      cose: new Map<unknown, unknown>([
        [1, 3],
        [3, -257],
        [-1, new Uint8Array(Buffer.from(jwk.n, 'base64url'))],
        [-2, new Uint8Array(Buffer.from(jwk.e, 'base64url'))],
      ]),
      privateKey,
      digest: 'sha256',
    });
  }
  {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
    if (jwk.x === undefined) throw new Error('missing Ed25519 x');
    cases.push({
      name: 'EdDSA',
      algorithm: 'EdDSA',
      cose: new Map<unknown, unknown>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))],
      ]),
      privateKey,
      digest: null,
    });
  }

  for (const entry of cases) {
    const coseKey = cborEncode(entry.cose);
    assert.equal(coseKeyToJwk(decodeCbor(coseKey)).algorithm, entry.algorithm);

    const credIdBytes = base64urlToBytes(credentialId);
    const regAuthData = buildAuthData(RP_ID, 0x45, 0, credIdBytes, coseKey);
    const regAttestation = cborEncode(
      new Map<unknown, unknown>([
        ['fmt', 'none'],
        ['authData', new Uint8Array(regAuthData)],
        ['attStmt', new Map()],
      ]),
    );
    const reg = verifyRegistration({
      attestationObject: regAttestation,
      clientDataJSON: base64urlToBytes(clientData('webauthn.create', challenge)),
      expectedChallenge: challenge,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    });
    assert.equal(reg.algorithm, entry.algorithm);

    const assertAuthData = buildAuthData(RP_ID, 0x05, 2);
    const assertClientData = clientData('webauthn.get', challenge);
    const signed = Buffer.concat([
      assertAuthData,
      sha256(base64urlToBytes(assertClientData)),
    ]);
    const signature =
      entry.digest === null
        ? sign(null, signed, entry.privateKey)
        : sign(entry.digest, signed, entry.privateKey);
    const result = verifyAssertion({
      clientDataJSON: base64urlToBytes(assertClientData),
      authenticatorData: new Uint8Array(assertAuthData),
      signature: new Uint8Array(signature),
      publicKey: reg.publicKey,
      algorithm: reg.algorithm,
      counter: 0,
      expectedChallenge: challenge,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    });
    assert.equal(result.counter, 2);
  }
});
