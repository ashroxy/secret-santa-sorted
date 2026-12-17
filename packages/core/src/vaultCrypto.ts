import { base64ToBytes, bytesToBase64 } from './crypto.js';
import type { ParticipantKeyBundle, WrappedVaultKey } from './types.js';

const PBKDF2_ITERATIONS = 600_000;

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto API is unavailable.');
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function derivePassphraseAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function derivePrfAesKey(
  prfOutput: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey('raw', toArrayBuffer(prfOutput), 'HKDF', false, [
    'deriveKey',
  ]);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapKeyBundleWithPassphrase(
  bundle: ParticipantKeyBundle,
  passphrase: string,
  vaultId: string
): Promise<WrappedVaultKey> {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Passphrase must be at least 6 characters.');
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`ss-vault/v1|${vaultId}|pbkdf2-passphrase`);

  const aesKey = await derivePassphraseAesKey(passphrase, salt, PBKDF2_ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(bundle));
  const ciphertext = await getSubtle().encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(plaintext)
  );

  return {
    version: 1,
    vaultId,
    wrapKind: 'pbkdf2-passphrase',
    kdf: {
      name: 'PBKDF2-SHA-256',
      saltB64: bytesToBase64(salt),
      iterations: PBKDF2_ITERATIONS,
    },
    aead: {
      name: 'AES-GCM',
      nonceB64: bytesToBase64(nonce),
      ciphertextB64: bytesToBase64(new Uint8Array(ciphertext)),
      aadB64: bytesToBase64(aad),
    },
    createdAt: new Date().toISOString(),
  };
}

export async function unwrapKeyBundleWithPassphrase(
  wrapped: WrappedVaultKey,
  passphrase: string
): Promise<ParticipantKeyBundle> {
  if (wrapped.wrapKind !== 'pbkdf2-passphrase') {
    throw new Error(`Expected pbkdf2-passphrase vault, got ${wrapped.wrapKind}`);
  }
  const salt = base64ToBytes(wrapped.kdf.saltB64);
  const nonce = base64ToBytes(wrapped.aead.nonceB64);
  const aad = base64ToBytes(wrapped.aead.aadB64);
  const ciphertext = base64ToBytes(wrapped.aead.ciphertextB64);

  const aesKey = await derivePassphraseAesKey(
    passphrase,
    salt,
    wrapped.kdf.iterations ?? PBKDF2_ITERATIONS
  );
  const plaintext = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(plaintext))) as ParticipantKeyBundle;
}

export async function wrapKeyBundleWithPrf(
  bundle: ParticipantKeyBundle,
  prfOutput: Uint8Array,
  credentialId: string,
  vaultId: string
): Promise<WrappedVaultKey> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const info = new TextEncoder().encode(`ss-sorted-prf-v1|${vaultId}`);
  const aad = new TextEncoder().encode(`ss-vault/v1|${vaultId}|webauthn-prf`);

  const aesKey = await derivePrfAesKey(prfOutput, salt, info);
  const plaintext = new TextEncoder().encode(JSON.stringify(bundle));
  const ciphertext = await getSubtle().encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(plaintext)
  );

  return {
    version: 1,
    vaultId,
    wrapKind: 'webauthn-prf',
    credentialId,
    kdf: {
      name: 'HKDF-SHA-256',
      saltB64: bytesToBase64(salt),
      infoB64: bytesToBase64(info),
    },
    aead: {
      name: 'AES-GCM',
      nonceB64: bytesToBase64(nonce),
      ciphertextB64: bytesToBase64(new Uint8Array(ciphertext)),
      aadB64: bytesToBase64(aad),
    },
    createdAt: new Date().toISOString(),
  };
}

export async function unwrapKeyBundleWithPrf(
  wrapped: WrappedVaultKey,
  prfOutput: Uint8Array
): Promise<ParticipantKeyBundle> {
  if (wrapped.wrapKind !== 'webauthn-prf') {
    throw new Error(`Expected webauthn-prf vault, got ${wrapped.wrapKind}`);
  }
  const salt = base64ToBytes(wrapped.kdf.saltB64);
  const info = base64ToBytes(wrapped.kdf.infoB64 ?? '');
  const nonce = base64ToBytes(wrapped.aead.nonceB64);
  const aad = base64ToBytes(wrapped.aead.aadB64);
  const ciphertext = base64ToBytes(wrapped.aead.ciphertextB64);

  const aesKey = await derivePrfAesKey(prfOutput, salt, info);
  const plaintext = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(plaintext))) as ParticipantKeyBundle;
}
