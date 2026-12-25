import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** Minimal CBOR encoder for building WebAuthn test vectors. */
export function cborEncode(value: unknown): Buffer {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('Only integer CBOR encoding is supported');
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    return Buffer.concat([cborHead(2, bytes.length), bytes]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([cborHead(4, value.length), ...value.map(cborEncode)]);
  }
  if (value instanceof Map) {
    const parts: Buffer[] = [];
    for (const [key, entry] of value) parts.push(cborEncode(key), cborEncode(entry));
    return Buffer.concat([cborHead(5, value.size), ...parts]);
  }
  if (value === false) return Buffer.from([0xf4]);
  if (value === true) return Buffer.from([0xf5]);
  if (value === null) return Buffer.from([0xf6]);
  throw new Error('Unsupported CBOR test value');
}

function cborHead(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(length, 1);
    return bytes;
  }
  const bytes = Buffer.alloc(5);
  bytes[0] = (major << 5) | 26;
  bytes.writeUInt32BE(length, 1);
  return bytes;
}

const SHA256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();
const B64URL = (data: Uint8Array): string => Buffer.from(data).toString('base64url');

function b64urlToBytes(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

export function buildAuthData(
  rpId: string,
  flags: number,
  counter: number,
  credentialId?: Uint8Array,
  coseKey?: Uint8Array,
): Buffer {
  const parts: Buffer[] = [SHA256(Buffer.from(rpId, 'utf8')), Buffer.from([flags])];
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  parts.push(count);
  if ((flags & 0x40) !== 0 && credentialId !== undefined && coseKey !== undefined) {
    parts.push(Buffer.alloc(16));
    const length = Buffer.alloc(2);
    length.writeUInt16BE(credentialId.length);
    parts.push(length, Buffer.from(credentialId), Buffer.from(coseKey));
  }
  return Buffer.concat(parts);
}

export interface PasskeyFixture {
  credentialId: string;
  register(
    challenge: string,
    options?: { flags?: number },
  ): {
    credentialId: string;
    clientDataJSON: string;
    attestationObject: string;
  };
  assert(
    challenge: string,
    options?: { counter?: number; flags?: number },
  ): {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  };
}

/** A synthetic ES256 passkey for registration/assertion tests. */
export function createPasskeyFixture(rpId: string, origin: string): PasskeyFixture {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string; y?: string };
  if (jwk.x === undefined || jwk.y === undefined) throw new Error('Missing EC coordinates');
  const x = b64urlToBytes(jwk.x);
  const y = b64urlToBytes(jwk.y);
  const credentialIdBytes = randomBytes(16);
  const credentialId = B64URL(credentialIdBytes);
  const coseKey = cborEncode(
    new Map<unknown, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(x)],
      [-3, new Uint8Array(y)],
    ]),
  );

  return {
    credentialId,
    register(challenge: string, options = {}) {
      const authData = buildAuthData(rpId, options.flags ?? 0x45, 0, credentialIdBytes, coseKey);
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: 'webauthn.create', challenge, origin }),
      );
      const attestationObject = cborEncode(
        new Map<unknown, unknown>([
          ['fmt', 'none'],
          ['authData', new Uint8Array(authData)],
          ['attStmt', new Map()],
        ]),
      );
      return {
        credentialId,
        clientDataJSON: B64URL(clientDataJSON),
        attestationObject: B64URL(attestationObject),
      };
    },
    assert(challenge: string, options = {}) {
      const counter = options.counter ?? 1;
      const flags = options.flags ?? 0x05;
      const authData = buildAuthData(rpId, flags, counter);
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge, origin }),
      );
      const signed = Buffer.concat([authData, SHA256(clientDataJSON)]);
      const signature = sign('sha256', signed, privateKey);
      return {
        credentialId,
        clientDataJSON: B64URL(clientDataJSON),
        authenticatorData: B64URL(authData),
        signature: B64URL(signature),
      };
    },
  };
}
