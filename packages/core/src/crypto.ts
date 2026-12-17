import type {
  EncryptedEnvelope,
  EncryptedEnvelopePayload,
  EnvelopeAadContext,
  ParticipantKeyBundle,
} from './types.js';

const RSA_PARAMS: RsaHashedKeyGenParams = {
  name: 'RSA-OAEP',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

const ECDSA_PARAMS: EcKeyGenParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
};

const AES_KEY_LENGTH = 256;
const AES_IV_BYTES = 12;

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto API is unavailable in this environment.');
  }
  return subtle;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await getSubtle().digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildEnvelopeAadString(ctx: EnvelopeAadContext): string {
  return `ss-sorted/v1|${ctx.roomId}|${ctx.giverId}|${ctx.edgeVersion}|${ctx.rosterHash}`;
}

export async function generateParticipantKeys(): Promise<ParticipantKeyBundle> {
  const subtle = getSubtle();
  const [encPair, signPair] = await Promise.all([
    subtle.generateKey(RSA_PARAMS, true, ['encrypt', 'decrypt']),
    subtle.generateKey(ECDSA_PARAMS, true, ['sign', 'verify']),
  ]);

  const [encPub, encPriv, signPub, signPriv] = await Promise.all([
    subtle.exportKey('spki', encPair.publicKey),
    subtle.exportKey('pkcs8', encPair.privateKey),
    subtle.exportKey('spki', signPair.publicKey),
    subtle.exportKey('pkcs8', signPair.privateKey),
  ]);

  return {
    encPublicKeySpki: bytesToBase64(new Uint8Array(encPub)),
    encPrivateKeyPkcs8: bytesToBase64(new Uint8Array(encPriv)),
    signPublicKeySpki: bytesToBase64(new Uint8Array(signPub)),
    signPrivateKeyPkcs8: bytesToBase64(new Uint8Array(signPriv)),
  };
}

export async function importPublicKey(publicKeySpki: string): Promise<CryptoKey> {
  const spkiBytes = base64ToBytes(publicKeySpki);
  return getSubtle().importKey(
    'spki',
    toArrayBuffer(spkiBytes),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    true,
    ['encrypt']
  );
}

export async function importPrivateKey(privateKeyPkcs8: string): Promise<CryptoKey> {
  const pkcs8Bytes = base64ToBytes(privateKeyPkcs8);
  return getSubtle().importKey(
    'pkcs8',
    toArrayBuffer(pkcs8Bytes),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    true,
    ['decrypt']
  );
}

export async function importSigningPrivateKey(privateKeyPkcs8: string): Promise<CryptoKey> {
  const pkcs8Bytes = base64ToBytes(privateKeyPkcs8);
  return getSubtle().importKey(
    'pkcs8',
    toArrayBuffer(pkcs8Bytes),
    ECDSA_PARAMS,
    true,
    ['sign']
  );
}

export async function importSigningPublicKey(publicKeySpki: string): Promise<CryptoKey> {
  const spkiBytes = base64ToBytes(publicKeySpki);
  return getSubtle().importKey(
    'spki',
    toArrayBuffer(spkiBytes),
    ECDSA_PARAMS,
    true,
    ['verify']
  );
}

export async function signData(privateKeyPkcs8: string, message: string): Promise<string> {
  const key = await importSigningPrivateKey(privateKeyPkcs8);
  const sig = await getSubtle().sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(message)
  );
  return bytesToBase64(new Uint8Array(sig));
}

export async function verifySignature(
  publicKeySpki: string,
  message: string,
  signatureBase64: string
): Promise<boolean> {
  try {
    const key = await importSigningPublicKey(publicKeySpki);
    return await getSubtle().verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      toArrayBuffer(base64ToBytes(signatureBase64)),
      new TextEncoder().encode(message)
    );
  } catch {
    return false;
  }
}

/**
 * Hybrid-encrypts a match payload with AES-256-GCM bound to AAD context,
 * then wraps the AES key with the giver's RSA-OAEP public key.
 */
export async function encryptEnvelope(
  publicKeySpki: string,
  payload: EncryptedEnvelopePayload,
  aadContext: EnvelopeAadContext
): Promise<string> {
  const subtle = getSubtle();
  const rsaPublicKey = await importPublicKey(publicKeySpki);

  const aesKey = await subtle.generateKey(
    { name: 'AES-GCM', length: AES_KEY_LENGTH },
    true,
    ['encrypt', 'decrypt']
  );
  const rawAesKey = await subtle.exportKey('raw', aesKey);

  const iv = globalThis.crypto.getRandomValues(new Uint8Array(AES_IV_BYTES));
  const aadString = buildEnvelopeAadString(aadContext);
  const aadBytes = new TextEncoder().encode(aadString);
  const encodedPayload = new TextEncoder().encode(JSON.stringify(payload));

  const ciphertextBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aadBytes) },
    aesKey,
    toArrayBuffer(encodedPayload)
  );

  const wrappedKeyBuffer = await subtle.encrypt(
    { name: 'RSA-OAEP' },
    rsaPublicKey,
    rawAesKey
  );

  const ciphertextB64 = bytesToBase64(new Uint8Array(ciphertextBuffer));
  const [aadHash, cipherHash] = await Promise.all([
    sha256Hex(aadString),
    sha256Hex(ciphertextB64),
  ]);

  const envelope: EncryptedEnvelope = {
    alg: 'RSA-OAEP-256+A256GCM',
    encryptedKey: bytesToBase64(new Uint8Array(wrappedKeyBuffer)),
    iv: bytesToBase64(iv),
    ciphertext: ciphertextB64,
    aadHash,
    cipherHash,
  };

  return bytesToBase64(new TextEncoder().encode(JSON.stringify(envelope)));
}

/**
 * Decrypts an AAD-bound Base64 envelope locally using the participant's RSA-OAEP private key.
 */
export async function decryptEnvelope(
  privateKeyPkcs8: string,
  envelopeBase64: string,
  aadContext: EnvelopeAadContext
): Promise<EncryptedEnvelopePayload> {
  const subtle = getSubtle();
  const rsaPrivateKey = await importPrivateKey(privateKeyPkcs8);

  const envelopeJson = new TextDecoder().decode(base64ToBytes(envelopeBase64));
  const envelope = JSON.parse(envelopeJson) as EncryptedEnvelope;

  if (envelope.alg !== 'RSA-OAEP-256+A256GCM') {
    throw new Error(`Unsupported envelope algorithm: ${envelope.alg}`);
  }

  const aadString = buildEnvelopeAadString(aadContext);
  const aadBytes = new TextEncoder().encode(aadString);

  const rawAesKey = await subtle.decrypt(
    { name: 'RSA-OAEP' },
    rsaPrivateKey,
    toArrayBuffer(base64ToBytes(envelope.encryptedKey))
  );

  const aesKey = await subtle.importKey('raw', rawAesKey, { name: 'AES-GCM' }, false, ['decrypt']);

  const plaintextBuffer = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(base64ToBytes(envelope.iv)),
      additionalData: toArrayBuffer(aadBytes),
    },
    aesKey,
    toArrayBuffer(base64ToBytes(envelope.ciphertext))
  );

  const plaintextJson = new TextDecoder().decode(new Uint8Array(plaintextBuffer));
  return JSON.parse(plaintextJson) as EncryptedEnvelopePayload;
}
