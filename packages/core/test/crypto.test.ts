import { describe, expect, it } from 'vitest';
import {
  decryptEnvelope,
  encryptEnvelope,
  generateParticipantKeys,
  signData,
  verifySignature,
} from '../src/crypto.js';
import type { EncryptedEnvelopePayload, EnvelopeAadContext } from '../src/types.js';

const baseAad: EnvelopeAadContext = {
  roomId: 'grp_test1',
  giverId: 'prt_alice',
  edgeVersion: 1,
  rosterHash: 'roster_abc',
};

describe('Web Crypto hybrid envelope encryption + AAD + ECDSA signing', () => {
  it('generates separate RSA-OAEP and ECDSA P-256 keys, encrypts with AAD, and decrypts locally', async () => {
    const keys = await generateParticipantKeys();

    const payload: EncryptedEnvelopePayload = {
      protocol: 'ss-sorted/v1',
      roomId: 'grp_test1',
      giverId: 'prt_alice',
      recipientId: 'prt_carol',
      recipientName: 'Carol Danvers',
      wishlist:
        'Mechanical keyboard keycaps (PBT, dark slate), pour-over coffee dripper (V60 ceramic), or any sci-fi paperback by Ted Chiang. '.repeat(
          4
        ),
      edgeVersion: 1,
      drawnAt: '2026-12-17T18:50:00.000Z',
    };

    const envelope = await encryptEnvelope(keys.encPublicKeySpki, payload, baseAad);
    expect(envelope).not.toContain('Carol');
    expect(envelope).not.toContain('keycaps');

    const decrypted = await decryptEnvelope(keys.encPrivateKeyPkcs8, envelope, baseAad);
    expect(decrypted).toEqual(payload);
  });

  it('rejects decryption when AAD context (room, giver, or version) is mismatched', async () => {
    const keys = await generateParticipantKeys();
    const payload: EncryptedEnvelopePayload = {
      protocol: 'ss-sorted/v1',
      roomId: 'grp_test1',
      giverId: 'prt_alice',
      recipientId: 'prt_bob',
      recipientName: 'Bob',
      wishlist: 'Fountain pen ink',
      edgeVersion: 1,
      drawnAt: '2026-12-17T18:50:00.000Z',
    };

    const envelope = await encryptEnvelope(keys.encPublicKeySpki, payload, baseAad);

    await expect(
      decryptEnvelope(keys.encPrivateKeyPkcs8, envelope, { ...baseAad, edgeVersion: 2 })
    ).rejects.toThrow();
    await expect(
      decryptEnvelope(keys.encPrivateKeyPkcs8, envelope, { ...baseAad, giverId: 'prt_eve' })
    ).rejects.toThrow();
  });

  it('fails to decrypt with a different participant private key', async () => {
    const alice = await generateParticipantKeys();
    const eve = await generateParticipantKeys();

    const envelope = await encryptEnvelope(
      alice.encPublicKeySpki,
      {
        protocol: 'ss-sorted/v1',
        roomId: 'grp_test1',
        giverId: 'prt_alice',
        recipientId: 'prt_bob',
        recipientName: 'Bob',
        wishlist: 'Fountain pen ink',
        edgeVersion: 1,
        drawnAt: '2026-12-17T18:50:00.000Z',
      },
      baseAad
    );

    await expect(decryptEnvelope(eve.encPrivateKeyPkcs8, envelope, baseAad)).rejects.toThrow();
  });

  it('signs and verifies ECDSA P-256 payloads and rejects tampering', async () => {
    const alice = await generateParticipantKeys();
    const sig = await signData(alice.signPrivateKeyPkcs8, 'event-hash-123');

    expect(await verifySignature(alice.signPublicKeySpki, 'event-hash-123', sig)).toBe(true);
    expect(await verifySignature(alice.signPublicKeySpki, 'event-hash-999', sig)).toBe(false);
  });
});
