/**
 * OpenPGP public-key parsing and Web Key Directory (WKD) helpers.
 *
 * Everything here is dependency-free: ASCII armor is decoded (with CRC24
 * validation), the OpenPGP packet stream is walked just far enough to reject
 * secret material and read User ID email addresses, and WKD lookup hashes are
 * computed as zbase32(SHA-1(lower-cased local part)) per
 * draft-koch-openpgp-webkey-service.
 */

import { createHash } from 'node:crypto';
import { isEmail } from './validate.ts';

export class PgpError extends Error {}

/** Upper bound for a pasted ASCII-armored key (characters). */
export const MAX_PGP_KEY_LENGTH = 256 * 1024;

export interface ParsedPublicKey {
  /** Raw OpenPGP packet bytes (no ASCII armor). */
  binary: Uint8Array;
  /** Lower-cased email addresses found in User ID packets. */
  emails: string[];
}

/** One WKD lookup entry for an email address in the key's User IDs. */
export interface WkdEntry {
  email: string;
  domain: string;
  hash: string;
}

const PUBLIC_KEY_PACKET = 6;
const SECRET_KEY_PACKET = 5;
const USER_ID_PACKET = 13;
const SECRET_SUBKEY_PACKET = 7;

// Bounds so a hostile pasted key cannot make packet walking allocate or loop
// excessively. Real public keys have a handful of packets and few chunks.
const MAX_PACKETS = 1024;
const MAX_PARTIAL_CHUNKS = 128;

const BEGIN_PUBLIC = '-----BEGIN PGP PUBLIC KEY BLOCK-----';
const END_PUBLIC = '-----END PGP PUBLIC KEY BLOCK-----';

const ZBASE32_ALPHABET = 'ybndrfg8ejkmcpqxot1uwisza345h769';

/**
 * Normalise an armored key for storage: LF line endings, trimmed lines, no
 * leading/trailing blank lines, and a single trailing newline. The blank line
 * that separates armor headers from the data is preserved.
 */
export function normalizeArmoredKey(value: string): string {
  const lines = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim());
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/** CRC24 as specified by RFC 4880 §6.1 (the `=XXXX` armor checksum). */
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

/** Decode an ASCII-armored public key, rejecting private key blocks. */
function armorToBinary(armored: string): Uint8Array {
  if (armored.length > MAX_PGP_KEY_LENGTH) {
    throw new PgpError(`The public key is too large (max ${MAX_PGP_KEY_LENGTH} characters).`);
  }
  if (/-----BEGIN PGP (?:PRIVATE|SECRET) KEY BLOCK-----/i.test(armored)) {
    throw new PgpError('This is a private key. Paste only your public key.');
  }
  const lines = armored
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim());
  const beginMarkers = lines.filter((line) => line.startsWith('-----BEGIN PGP'));
  if (beginMarkers.length !== 1) {
    throw new PgpError('Paste a single ASCII-armored OpenPGP public key block.');
  }
  const begin = lines.indexOf(BEGIN_PUBLIC);
  const end = lines.indexOf(END_PUBLIC);
  if (begin === -1 || end === -1 || end <= begin) {
    throw new PgpError('The key must be an ASCII-armored "PGP PUBLIC KEY BLOCK".');
  }

  // Between the markers: optional armor headers, a blank line, base64 data,
  // and an optional `=checksum` line. If a blank line is present, assume any
  // lines before it are headers; otherwise treat everything as data.
  const between = lines.slice(begin + 1, end);
  const blankIndex = between.findIndex((line) => line.length === 0);
  const dataStart = blankIndex === -1 ? 0 : blankIndex + 1;
  const dataLines = between.slice(dataStart).filter((line) => line.length > 0);

  let checksumLine: string | undefined;
  const last = dataLines[dataLines.length - 1];
  if (last !== undefined && last.startsWith('=')) {
    checksumLine = last.slice(1);
    dataLines.pop();
  }
  if (dataLines.length === 0) throw new PgpError('The key armor contains no data.');
  for (const line of dataLines) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(line)) {
      throw new PgpError('The key armor contains invalid base64 data.');
    }
  }
  const base64 = dataLines.join('');
  if (base64.length % 4 !== 0) throw new PgpError('The key armor contains invalid base64 data.');
  const binary = Uint8Array.from(Buffer.from(base64, 'base64'));
  if (binary.length === 0) throw new PgpError('The key armor contains no data.');

  if (checksumLine !== undefined) {
    if (!/^[A-Za-z0-9+/]{4}$/.test(checksumLine)) {
      throw new PgpError('The key armor checksum is malformed.');
    }
    const bytes = Buffer.from(checksumLine, 'base64');
    if (bytes.length !== 3) throw new PgpError('The key armor checksum is malformed.');
    const actual = (bytes[0]! << 16) | (bytes[1]! << 8) | bytes[2]!;
    if (actual !== crc24(binary)) throw new PgpError('The key armor checksum does not match.');
  }
  return binary;
}

interface OpenPgpPacket {
  tag: number;
  body: Uint8Array;
}

/** Walk the OpenPGP packet stream (RFC 4880 §4.2), validating lengths. */
function parsePackets(binary: Uint8Array): OpenPgpPacket[] {
  const packets: OpenPgpPacket[] = [];
  let pos = 0;

  const readByte = (): number => {
    if (pos >= binary.length) throw new PgpError('The key data is truncated.');
    const value = binary[pos]!;
    pos += 1;
    return value;
  };
  const readLength4 = (): number => {
    const b0 = readByte();
    const b1 = readByte();
    const b2 = readByte();
    const b3 = readByte();
    return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  };

  while (pos < binary.length) {
    if (packets.length >= MAX_PACKETS) {
      throw new PgpError('The key data contains too many packets.');
    }
    const first = readByte();
    if ((first & 0x80) === 0) {
      throw new PgpError('The key data is not a valid OpenPGP packet stream.');
    }
    const newFormat = (first & 0x40) !== 0;
    let tag: number;
    let body: Uint8Array;

    if (newFormat) {
      tag = first & 0x3f;
      const chunks: Uint8Array[] = [];
      let total = 0;
      let done = false;
      while (!done) {
        if (chunks.length >= MAX_PARTIAL_CHUNKS) {
          throw new PgpError('The key data has too many partial length chunks.');
        }
        const octet = readByte();
        let chunkLength: number;
        if (octet < 192) {
          chunkLength = octet;
          done = true;
        } else if (octet < 224) {
          const next = readByte();
          chunkLength = ((octet - 192) << 8) + next + 192;
          done = true;
        } else if (octet === 255) {
          chunkLength = readLength4();
          done = true;
        } else {
          // Partial body length (RFC 4880 §4.2.2.4): more length octets follow.
          chunkLength = 1 << (octet & 0x1f);
        }
        if (pos + chunkLength > binary.length) {
          throw new PgpError('The key data is truncated.');
        }
        chunks.push(binary.subarray(pos, pos + chunkLength));
        total += chunkLength;
        pos += chunkLength;
        if (!done && pos >= binary.length) throw new PgpError('The key data is truncated.');
      }
      body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
    } else {
      tag = (first >> 2) & 0x0f;
      const lengthType = first & 0x03;
      let packetLength: number;
      if (lengthType === 0) {
        packetLength = readByte();
      } else if (lengthType === 1) {
        const hi = readByte();
        const lo = readByte();
        packetLength = (hi << 8) | lo;
      } else if (lengthType === 2) {
        packetLength = readLength4();
      } else {
        packetLength = binary.length - pos;
      }
      if (pos + packetLength > binary.length) throw new PgpError('The key data is truncated.');
      body = binary.subarray(pos, pos + packetLength);
      pos += packetLength;
    }
    packets.push({ tag, body });
  }

  if (packets.length === 0) throw new PgpError('The key data contains no packets.');
  return packets;
}

/** ASCII-only lowercase: WKD lower-cases ASCII but leaves non-ASCII unchanged. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32));
}

/** Extract email addresses from an OpenPGP User ID string ("Name <addr>"). */
function emailsFromUserId(userId: string): string[] {
  const found: string[] = [];
  const angle = /<([^<>\s]+@[^<>\s]+)>/g;
  let match: RegExpExecArray | null;
  while ((match = angle.exec(userId)) !== null) {
    const email = asciiLower(match[1]!.trim());
    if (isEmail(email)) found.push(email);
  }
  if (found.length === 0) {
    const bare = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
    while ((match = bare.exec(userId)) !== null) {
      const email = asciiLower(match[0]);
      if (isEmail(email)) found.push(email);
    }
  }
  return found;
}

let lastParsed: { armored: string; parsed: ParsedPublicKey } | undefined;

/**
 * Validate an ASCII-armored OpenPGP public key and extract its email User IDs.
 * Rejects private keys, non-public-key blocks, truncated/malformed packets,
 * keys with no User ID, and keys with no email address in a User ID (which
 * Web Key Directory needs). The last result is cached by exact input because
 * the key is immutable in the database and read on every WKD request.
 */
export function parseArmoredPublicKey(armored: string): ParsedPublicKey {
  if (lastParsed !== undefined && lastParsed.armored === armored) return lastParsed.parsed;

  const binary = armorToBinary(armored);
  const packets = parsePackets(binary);

  const first = packets[0]!;
  if (first.tag !== PUBLIC_KEY_PACKET) {
    throw new PgpError('The key block does not start with a public key packet.');
  }
  const version = first.body[0];
  if (version !== 4 && version !== 6) {
    throw new PgpError('Unsupported OpenPGP public key version.');
  }

  let hasUserId = false;
  const emails = new Set<string>();
  for (const packet of packets) {
    if (packet.tag === SECRET_KEY_PACKET || packet.tag === SECRET_SUBKEY_PACKET) {
      throw new PgpError('The key block contains secret key material. Paste only your public key.');
    }
    if (packet.tag === USER_ID_PACKET) {
      hasUserId = true;
      const userId = new TextDecoder().decode(packet.body);
      for (const email of emailsFromUserId(userId)) emails.add(email);
    }
  }
  if (!hasUserId) throw new PgpError('The key has no User ID packet.');
  if (emails.size === 0) {
    throw new PgpError(
      'The key has no User ID with an email address, which Web Key Directory needs.',
    );
  }

  const parsed: ParsedPublicKey = { binary, emails: [...emails] };
  lastParsed = { armored, parsed };
  return parsed;
}

/** zbase32 (RFC 6189 §5.1.6) used by WKD for the hashed local-part. */
function zbase32(bytes: Uint8Array): string {
  let output = '';
  let accumulator = 0;
  let bits = 0;
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += ZBASE32_ALPHABET[(accumulator >> bits) & 31]!;
    }
  }
  if (bits > 0) output += ZBASE32_ALPHABET[(accumulator << (5 - bits)) & 31]!;
  return output;
}

/**
 * The WKD lookup hash for an email address: zbase32(SHA-1(ascii-lower local
 * part)). Returns undefined when the address has no usable local part.
 */
export function wkdHashForEmail(email: string): string | undefined {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return undefined;
  const localPart = asciiLower(email.slice(0, at));
  const digest = createHash('sha1').update(Buffer.from(localPart, 'utf8')).digest();
  return zbase32(new Uint8Array(digest));
}

/** Deduplicated WKD entries for every email address found in the key. */
export function wkdEntries(emails: readonly string[]): WkdEntry[] {
  const entries: WkdEntry[] = [];
  const seen = new Set<string>();
  for (const raw of emails) {
    const email = asciiLower(raw.trim());
    const at = email.lastIndexOf('@');
    if (at <= 0 || at === email.length - 1) continue;
    const hash = wkdHashForEmail(email);
    if (hash === undefined) continue;
    const domain = email.slice(at + 1);
    const key = `${domain}\u0000${hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ email, domain, hash });
  }
  return entries;
}
