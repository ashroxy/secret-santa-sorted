import { describe, expect, it } from 'vitest';
import { generateParticipantKeys } from '../src/crypto.js';
import {
  unwrapKeyBundleWithPassphrase,
  unwrapKeyBundleWithPrf,
  wrapKeyBundleWithPassphrase,
  wrapKeyBundleWithPrf,
} from '../src/vaultCrypto.js';

describe('Zero-knowledge vault key wrapping', () => {
  it('wraps and unwraps a ParticipantKeyBundle with a passphrase and rejects wrong passphrases', async () => {
    const bundle = await generateParticipantKeys();
    const wrapped = await wrapKeyBundleWithPassphrase(bundle, 'winter-hacks-2026', 'grp_1:prt_1');

    expect(wrapped.aead.ciphertextB64).not.toContain(bundle.encPrivateKeyPkcs8);

    const restored = await unwrapKeyBundleWithPassphrase(wrapped, 'winter-hacks-2026');
    expect(restored).toEqual(bundle);

    await expect(unwrapKeyBundleWithPassphrase(wrapped, 'wrong-passphrase')).rejects.toThrow();
  });

  it('wraps and unwraps a ParticipantKeyBundle with WebAuthn PRF HKDF output', async () => {
    const bundle = await generateParticipantKeys();
    const prfOutput = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const wrapped = await wrapKeyBundleWithPrf(bundle, prfOutput, 'cred_abc', 'grp_1:prt_1');

    const restored = await unwrapKeyBundleWithPrf(wrapped, prfOutput);
    expect(restored).toEqual(bundle);

    const wrongPrf = globalThis.crypto.getRandomValues(new Uint8Array(32));
    await expect(unwrapKeyBundleWithPrf(wrapped, wrongPrf)).rejects.toThrow();
  });
});
