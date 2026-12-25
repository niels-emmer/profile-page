/**
 * Minimal dependency-free WebAuthn (passkey) verification.
 *
 * Covers what a single-user admin login needs: registration with attestation
 * conveyance `none` (the attestation statement is not validated — the
 * credential public key is what we trust and later verify signatures with),
 * and assertion verification for ES256, RS256, and EdDSA credentials.
 * Uses only `node:crypto` (invariants.md #1).
 *
 * Every function treats browser input as hostile: lengths, CBOR structure, key
 * formats, origin, RP ID hash, flags, and signatures are all checked.
 */
import { createHash, createPublicKey, verify, type webcrypto } from 'node:crypto';

type JsonWebKey = webcrypto.JsonWebKey;

export class WebAuthnError extends Error {}

/* ----------------------------- base64url ------------------------------- */

export function bytesToBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export function base64urlToBytes(input: string): Uint8Array {
  if (input.length === 0 || input.length % 4 === 1 || !/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new WebAuthnError('Invalid base64url value');
  }
  try {
    return new Uint8Array(Buffer.from(input, 'base64url'));
  } catch {
    throw new WebAuthnError('Invalid base64url value');
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytes).digest());
}

/* -------------------------------- CBOR --------------------------------- */

export type CborValue =
  | number
  | string
  | Uint8Array
  | boolean
  | null
  | undefined
  | CborValue[]
  | Map<unknown, unknown>;

interface CborState {
  bytes: Uint8Array;
  offset: number;
  depth: number;
}

const MAX_CBOR_DEPTH = 16;

function readByte(state: CborState): number {
  if (state.offset >= state.bytes.length) throw new WebAuthnError('Truncated CBOR');
  const value = state.bytes[state.offset]!;
  state.offset += 1;
  return value;
}

function readArgument(state: CborState, additional: number): number {
  if (additional < 24) return additional;
  if (additional === 24) return readByte(state);
  if (additional === 25) {
    const a = readByte(state);
    const b = readByte(state);
    return (a << 8) | b;
  }
  if (additional === 26) {
    const a = readByte(state);
    const b = readByte(state);
    const c = readByte(state);
    const d = readByte(state);
    return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  }
  if (additional === 27) {
    let value = 0;
    for (let i = 0; i < 8; i++) value = value * 256 + readByte(state);
    if (!Number.isSafeInteger(value)) throw new WebAuthnError('CBOR integer too large');
    return value;
  }
  throw new WebAuthnError('Indefinite or unsupported CBOR length');
}

function readItem(state: CborState): CborValue {
  const initial = readByte(state);
  const major = initial >> 5;
  const additional = initial & 0x1f;

  if (major === 7) {
    if (additional === 20) return false;
    if (additional === 21) return true;
    if (additional === 22) return null;
    if (additional === 23) return undefined;
    throw new WebAuthnError('Unsupported CBOR simple value');
  }
  if (major === 6) {
    if (state.depth >= MAX_CBOR_DEPTH) throw new WebAuthnError('CBOR nesting too deep');
    readArgument(state, additional);
    state.depth += 1;
    try {
      return readItem(state);
    } finally {
      state.depth -= 1;
    }
  }

  const length = readArgument(state, additional);
  if (major === 0) return length;
  if (major === 1) return -1 - length;
  if (major === 2) {
    if (length > state.bytes.length - state.offset) throw new WebAuthnError('Truncated CBOR bytes');
    const value = state.bytes.subarray(state.offset, state.offset + length);
    state.offset += length;
    return value;
  }
  if (major === 3) {
    if (length > state.bytes.length - state.offset) throw new WebAuthnError('Truncated CBOR text');
    const value = Buffer.from(
      state.bytes.subarray(state.offset, state.offset + length),
    ).toString('utf8');
    state.offset += length;
    return value;
  }
  if (major === 4 || major === 5) {
    if (state.depth >= MAX_CBOR_DEPTH) throw new WebAuthnError('CBOR nesting too deep');
    if (length > state.bytes.length - state.offset) throw new WebAuthnError('CBOR container too large');
    state.depth += 1;
    try {
      if (major === 4) {
        const items: CborValue[] = [];
        for (let i = 0; i < length; i++) items.push(readItem(state));
        return items;
      }
      const map = new Map<unknown, unknown>();
      for (let i = 0; i < length; i++) {
        const key = readItem(state);
        if (
          typeof key !== 'number' &&
          typeof key !== 'string' &&
          typeof key !== 'boolean' &&
          key !== null
        ) {
          throw new WebAuthnError('Unsupported CBOR map key');
        }
        map.set(key, readItem(state));
      }
      return map;
    } finally {
      state.depth -= 1;
    }
  }
  throw new WebAuthnError('Unsupported CBOR major type');
}

export function decodeCborWithOffset(bytes: Uint8Array): { value: CborValue; consumed: number } {
  const state: CborState = { bytes, offset: 0, depth: 0 };
  const value = readItem(state);
  return { value, consumed: state.offset };
}

export function decodeCbor(bytes: Uint8Array): CborValue {
  return decodeCborWithOffset(bytes).value;
}

/* ------------------------------ auth data ------------------------------ */

export interface AuthData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  credentialId: Uint8Array | undefined;
  coseKey: Uint8Array | undefined;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

export function parseAuthData(bytes: Uint8Array): AuthData {
  if (bytes.length < 37) throw new WebAuthnError('Authenticator data too short');
  const view = Buffer.from(bytes);
  const rpIdHash = bytes.subarray(0, 32);
  const flags = bytes[32]!;
  if ((flags & FLAG_ED) !== 0) throw new WebAuthnError('WebAuthn extensions are not supported');
  const signCount = view.readUInt32BE(33);
  let offset = 37;
  let credentialId: Uint8Array | undefined;
  let coseKey: Uint8Array | undefined;
  if ((flags & FLAG_AT) !== 0) {
    if (bytes.length < offset + 18) throw new WebAuthnError('Attested credential data truncated');
    offset += 16; // AAGUID
    const credentialLength = view.readUInt16BE(offset);
    offset += 2;
    if (credentialLength === 0 || bytes.length < offset + credentialLength) {
      throw new WebAuthnError('Credential ID truncated');
    }
    credentialId = bytes.subarray(offset, offset + credentialLength);
    offset += credentialLength;
    if (offset >= bytes.length) throw new WebAuthnError('Credential public key missing');
    coseKey = bytes.subarray(offset);
  }
  return { rpIdHash, flags, signCount, credentialId, coseKey };
}

/* ----------------------------- COSE key -------------------------------- */

type WebAuthnAlgorithm = 'ES256' | 'RS256' | 'EdDSA';

function numberKey(map: Map<unknown, unknown>, key: number): number {
  const value = map.get(key);
  if (typeof value !== 'number') throw new WebAuthnError('Credential key is missing a field');
  return value;
}

function bytesKey(map: Map<unknown, unknown>, key: number): Uint8Array {
  const value = map.get(key);
  if (!(value instanceof Uint8Array)) throw new WebAuthnError('Credential key is missing a field');
  return value;
}

/** Convert a COSE public key from authenticator data to a JWK + algorithm. */
export function coseKeyToJwk(value: CborValue): { jwk: JsonWebKey; algorithm: WebAuthnAlgorithm } {
  if (!(value instanceof Map)) throw new WebAuthnError('Unsupported credential key');
  const kty = numberKey(value, 1);
  const alg = numberKey(value, 3);
  if (kty === 2) {
    if (alg !== -7) throw new WebAuthnError('Unsupported EC credential algorithm');
    if (numberKey(value, -1) !== 1) throw new WebAuthnError('Unsupported EC curve');
    const x = bytesKey(value, -2);
    const y = bytesKey(value, -3);
    if (x.length !== 32 || y.length !== 32) throw new WebAuthnError('Invalid EC key length');
    return {
      jwk: { kty: 'EC', crv: 'P-256', x: bytesToBase64url(x), y: bytesToBase64url(y) },
      algorithm: 'ES256',
    };
  }
  if (kty === 3) {
    if (alg !== -257) throw new WebAuthnError('Unsupported RSA credential algorithm');
    const n = bytesKey(value, -1);
    const e = bytesKey(value, -2);
    if (n.length < 128 || e.length === 0 || e.length > 8) throw new WebAuthnError('Invalid RSA key');
    return {
      jwk: { kty: 'RSA', n: bytesToBase64url(n), e: bytesToBase64url(e) },
      algorithm: 'RS256',
    };
  }
  if (kty === 1) {
    if (alg !== -8) throw new WebAuthnError('Unsupported OKP credential algorithm');
    if (numberKey(value, -1) !== 6) throw new WebAuthnError('Unsupported OKP curve');
    const x = bytesKey(value, -2);
    if (x.length !== 32) throw new WebAuthnError('Invalid Ed25519 key length');
    return {
      jwk: { kty: 'OKP', crv: 'Ed25519', x: bytesToBase64url(x) },
      algorithm: 'EdDSA',
    };
  }
  throw new WebAuthnError('Unsupported credential key type');
}

/* --------------------------- verification ------------------------------ */

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
}

function parseClientData(bytes: Uint8Array): ClientData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new WebAuthnError('Client data is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) throw new WebAuthnError('Client data is malformed');
  const record = parsed as Record<string, unknown>;
  if (
    typeof record['type'] !== 'string' ||
    typeof record['challenge'] !== 'string' ||
    typeof record['origin'] !== 'string'
  ) {
    throw new WebAuthnError('Client data is malformed');
  }
  return { type: record['type'], challenge: record['challenge'], origin: record['origin'] };
}

function checkClientData(
  client: ClientData,
  expectedType: string,
  expectedChallenge: string,
  expectedOrigin: string,
): void {
  if (client.type !== expectedType) throw new WebAuthnError('Unexpected ceremony type');
  if (client.origin !== expectedOrigin) throw new WebAuthnError('Origin does not match');
  let challengeBytes: Uint8Array;
  let expectedBytes: Uint8Array;
  try {
    challengeBytes = base64urlToBytes(client.challenge);
    expectedBytes = base64urlToBytes(expectedChallenge);
  } catch {
    throw new WebAuthnError('Invalid challenge');
  }
  if (!bytesEqual(challengeBytes, expectedBytes)) throw new WebAuthnError('Challenge does not match');
}

export interface RegistrationInput {
  attestationObject: Uint8Array;
  clientDataJSON: Uint8Array;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}

export interface RegistrationResult {
  credentialId: string;
  /** Public key as a JSON JWK. */
  publicKey: string;
  algorithm: WebAuthnAlgorithm;
}

export function verifyRegistration(input: RegistrationInput): RegistrationResult {
  const client = parseClientData(input.clientDataJSON);
  checkClientData(client, 'webauthn.create', input.expectedChallenge, input.expectedOrigin);

  const attestation = decodeCbor(input.attestationObject);
  if (!(attestation instanceof Map)) throw new WebAuthnError('Attestation object is malformed');
  const authDataValue = attestation.get('authData');
  if (!(authDataValue instanceof Uint8Array)) throw new WebAuthnError('Attestation is missing authData');

  const authData = parseAuthData(authDataValue);
  if (!bytesEqual(authData.rpIdHash, sha256(Buffer.from(input.expectedRpId, 'utf8')))) {
    throw new WebAuthnError('RP ID hash does not match');
  }
  if ((authData.flags & FLAG_UP) === 0) throw new WebAuthnError('User presence required');
  if ((authData.flags & FLAG_UV) === 0) throw new WebAuthnError('User verification required');
  if ((authData.flags & FLAG_AT) === 0 || authData.credentialId === undefined || authData.coseKey === undefined) {
    throw new WebAuthnError('Attested credential data missing');
  }

  const cose = decodeCborWithOffset(authData.coseKey);
  if (cose.consumed !== authData.coseKey.length) {
    throw new WebAuthnError('Unexpected trailing data after credential key');
  }
  const { jwk, algorithm } = coseKeyToJwk(cose.value);
  try {
    createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new WebAuthnError('Credential public key is invalid');
  }
  return {
    credentialId: bytesToBase64url(authData.credentialId),
    publicKey: JSON.stringify(jwk),
    algorithm,
  };
}

export interface AssertionInput {
  clientDataJSON: Uint8Array;
  authenticatorData: Uint8Array;
  signature: Uint8Array;
  /** The stored credential (public key JWK JSON, algorithm, last counter). */
  publicKey: string;
  algorithm: string;
  counter: number;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}

export interface AssertionResult {
  /** The counter to persist (never decreases; synced passkeys report 0). */
  counter: number;
}

function verifySignature(
  algorithm: string,
  publicKey: string,
  signedData: Uint8Array,
  signature: Uint8Array,
): boolean {
  let jwk: JsonWebKey;
  try {
    jwk = JSON.parse(publicKey) as JsonWebKey;
  } catch {
    throw new WebAuthnError('Stored public key is malformed');
  }
  const matchesKey =
    (algorithm === 'ES256' && jwk.kty === 'EC' && jwk.crv === 'P-256') ||
    (algorithm === 'RS256' && jwk.kty === 'RSA') ||
    (algorithm === 'EdDSA' && jwk.kty === 'OKP' && jwk.crv === 'Ed25519');
  if (!matchesKey) throw new WebAuthnError('Credential algorithm does not match key');
  let key;
  try {
    key = createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new WebAuthnError('Stored public key is invalid');
  }
  try {
    if (algorithm === 'ES256' || algorithm === 'RS256') {
      return verify('sha256', signedData, key, signature);
    }
    if (algorithm === 'EdDSA') {
      return verify(null, signedData, key, signature);
    }
  } catch {
    return false;
  }
  throw new WebAuthnError('Unsupported credential algorithm');
}

export function verifyAssertion(input: AssertionInput): AssertionResult {
  const client = parseClientData(input.clientDataJSON);
  checkClientData(client, 'webauthn.get', input.expectedChallenge, input.expectedOrigin);

  const authData = parseAuthData(input.authenticatorData);
  if (!bytesEqual(authData.rpIdHash, sha256(Buffer.from(input.expectedRpId, 'utf8')))) {
    throw new WebAuthnError('RP ID hash does not match');
  }
  if ((authData.flags & FLAG_UP) === 0) throw new WebAuthnError('User presence required');
  if ((authData.flags & FLAG_UV) === 0) throw new WebAuthnError('User verification required');

  const signedData = new Uint8Array(
    input.authenticatorData.length + 32,
  );
  signedData.set(input.authenticatorData, 0);
  signedData.set(sha256(input.clientDataJSON), input.authenticatorData.length);
  if (!verifySignature(input.algorithm, input.publicKey, signedData, input.signature)) {
    throw new WebAuthnError('Signature verification failed');
  }

  if (authData.signCount !== 0 && authData.signCount <= input.counter) {
    throw new WebAuthnError('Sign counter did not increase');
  }
  return { counter: authData.signCount > input.counter ? authData.signCount : input.counter };
}
