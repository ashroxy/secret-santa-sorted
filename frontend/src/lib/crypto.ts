/* ------------------------------------------------------------------ */
/*  Crypto primitives — Web Crypto API (AES-256-GCM, SHA-256, PBKDF2)  */
/* ------------------------------------------------------------------ */

const te = new TextEncoder();
const td = new TextDecoder();

export function b64encode(data: Uint8Array): string {
  let s = "";
  data.forEach((b) => {
    s += String.fromCharCode(b);
  });
  return btoa(s);
}

export function b64decode(str: string): Uint8Array {
  const s = atob(str.trim());
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomId(len = 10): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const arr = crypto.getRandomValues(new Uint8Array(len));
  return [...arr].map((b) => chars[b % chars.length]).join("");
}

export async function sha256(str: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", te.encode(str));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* ------------------------- participant keys ------------------------ */

export interface GeneratedKey {
  key: CryptoKey;
  jwkStr: string;
  fingerprint: string;
}

export async function generateKey(): Promise<GeneratedKey> {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const jwkStr = b64encode(te.encode(JSON.stringify(jwk)));
  const fingerprint = (await sha256(jwkStr)).slice(0, 12).toUpperCase();
  return { key, jwkStr, fingerprint };
}

export async function importKey(jwkStr: string): Promise<CryptoKey> {
  const jwk = JSON.parse(td.decode(b64decode(jwkStr)));
  return crypto.subtle.importKey("jwk", jwk, { name: "AES-GCM", length: 256 }, true, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptText(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(plaintext));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ct), 12);
  return b64encode(out);
}

export async function decryptText(key: CryptoKey, blob: string): Promise<string> {
  const raw = b64decode(blob);
  const iv = raw.slice(0, 12);
  const ct = raw.slice(12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct as BufferSource);
  return td.decode(pt);
}

/* ------------------- passphrase cloud backup (PBKDF2) -------------- */

async function derivePassKey(passphrase: string, salt: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: te.encode(salt), iterations: 120000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

export async function makeCloudBackup(jwkStr: string, passphrase: string): Promise<string> {
  const salt = b64encode(crypto.getRandomValues(new Uint8Array(16)));
  const key = await derivePassKey(passphrase, salt);
  const blob = await encryptText(key, jwkStr);
  return JSON.stringify({ v: 1, salt, blob });
}

export async function restoreCloudBackup(backup: string, passphrase: string): Promise<string> {
  const { salt, blob } = JSON.parse(backup) as { salt: string; blob: string };
  const key = await derivePassKey(passphrase, salt);
  return decryptText(key, blob);
}
