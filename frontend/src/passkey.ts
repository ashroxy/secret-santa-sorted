import { base64ToBytes, bytesToBase64 } from '@sss/core';

const PRF_INPUT = new TextEncoder().encode('ss-sorted-vault-prf-v1');

export function isWebAuthnAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator.credentials?.create === 'function'
  );
}

interface PrfExtensionResult {
  prf?: {
    enabled?: boolean;
    results?: {
      first?: ArrayBuffer;
    };
  };
}

export async function createPasskeyPrfSecret(displayName: string, participantId: string): Promise<{
  credentialIdB64: string;
  prfOutput: Uint8Array;
}> {
  if (!isWebAuthnAvailable()) {
    throw new Error('Passkeys (WebAuthn) are not supported in this browser.');
  }
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = new TextEncoder().encode(participantId);

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Secret Santa, Sorted', id: location.hostname },
      user: {
        id: userId,
        name: displayName,
        displayName,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      extensions: {
        prf: { eval: { first: PRF_INPUT } },
      } as unknown as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  if (!cred) throw new Error('Passkey creation was cancelled.');

  const ext = cred.getClientExtensionResults() as unknown as PrfExtensionResult;
  const first = ext.prf?.results?.first;
  if (first) {
    return {
      credentialIdB64: bytesToBase64(new Uint8Array(cred.rawId)),
      prfOutput: new Uint8Array(first),
    };
  }

  // Some authenticators return PRF only on get() after create()
  const credentialIdB64 = bytesToBase64(new Uint8Array(cred.rawId));
  const prfOutput = await getPasskeyPrfSecret(credentialIdB64);
  return { credentialIdB64, prfOutput };
}

export async function getPasskeyPrfSecret(credentialIdB64: string): Promise<Uint8Array> {
  if (!isWebAuthnAvailable()) {
    throw new Error('Passkeys (WebAuthn) are not supported in this browser.');
  }
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: location.hostname,
      allowCredentials: [
        {
          type: 'public-key',
          id: base64ToBytes(credentialIdB64) as BufferSource,
        },
      ],
      userVerification: 'required',
      extensions: {
        prf: { eval: { first: PRF_INPUT } },
      } as unknown as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) throw new Error('Passkey verification was cancelled.');

  const ext = assertion.getClientExtensionResults() as unknown as PrfExtensionResult;
  const first = ext.prf?.results?.first;
  if (!first) {
    throw new Error('This authenticator does not support the WebAuthn PRF extension. Use a passphrase backup instead.');
  }
  return new Uint8Array(first);
}
