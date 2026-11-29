import { hmac } from '@noble/hashes/hmac.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * The same library runs in Node and in the browser, so the server code needs no `node:crypto` shim.
 * scrypt parameters: N=16384, r=8, p=1 is the Node default and the cost this app was measured at
 * (see docs/DECISIONS.md ADR-08); tests lower N so they stay quick, and one test pins the default.
 */
export const SCRYPT_N = 16_384;

export const randomBytes = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const sha256Hex = (text: string): string => bytesToHex(sha256(utf8ToBytes(text)));

export const hmacHex = (key: string, text: string): string =>
  bytesToHex(hmac(sha256, utf8ToBytes(key), utf8ToBytes(text)));

export async function hashPin(pin: string, saltHex: string, n: number = SCRYPT_N): Promise<string> {
  const key = await scryptAsync(utf8ToBytes(pin), hexToBytes(saltHex), { N: n, r: 8, p: 1, dkLen: 32 });
  return bytesToHex(key);
}

export const newSaltHex = (): string => bytesToHex(randomBytes(16));

/** Compares two hex strings without stopping at the first difference. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 128 random bits as base64url, for session tokens. */
export function newToken(): string {
  return btoa(String.fromCharCode(...randomBytes(16)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `MP` plus eight Crockford base32 characters (40 bits): an opaque public id for a payment request. */
export function newReference(): string {
  const b = randomBytes(8);
  let out = 'MP';
  for (let i = 0; i < 8; i++) out += CROCKFORD[(b[i] as number) & 31];
  return out;
}
