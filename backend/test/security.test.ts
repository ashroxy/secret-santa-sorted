import {
  decryptEnvelope,
  generateParticipantKeys,
  sha256Hex,
  signData,
  wrapKeyBundleWithPassphrase,
} from '@sss/core';
import { describe, expect, it } from 'vitest';
import { SecretSantaService } from '../src/handlers.js';
import { MemoryRepository } from '../src/repository.js';

describe('Adversarial Security & Penetration Tests', () => {
  it('issues >=128-bit bearer tokens and rejects oversized DoS payloads', async () => {
    const service = new SecretSantaService(new MemoryRepository());

    const tooLongName = await service.createGroup({ name: 'A'.repeat(81), budget: '₹500' });
    expect(tooLongName.status).toBe(400);

    const tooManyRules = await service.createGroup({
      name: 'Valid Group',
      budget: '₹500',
      forbiddenPairs: Array.from({ length: 101 }, (_, i) => ({
        giverName: `P${i}`,
        recipientName: `Q${i}`,
      })),
    });
    expect(tooManyRules.status).toBe(400);

    const created = await service.createGroup({ name: 'Sec Group', budget: '₹500' });
    expect(created.status).toBe(201);
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    expect(inviteToken.replace(/^tok_/, '')).toHaveLength(32);
    expect(adminToken.replace(/^adm_/, '')).toHaveLength(32);

    const keys = await generateParticipantKeys();
    const oversizedWish = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Alice',
      wishlist: 'W'.repeat(1001),
      encPublicKey: keys.encPublicKeySpki,
      signPublicKey: keys.signPublicKeySpki,
    });
    expect(oversizedWish.status).toBe(400);

    const malformedKey = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Bob',
      wishlist: 'Coffee',
      encPublicKey: 'not-a-valid-spki-key',
      signPublicKey: keys.signPublicKeySpki,
    });
    expect(malformedKey.status).toBe(400);
  });

  it('blocks privilege escalation, cross-actor ECDSA replay, and AAD envelope tampering', async () => {
    const service = new SecretSantaService(new MemoryRepository());
    const created = await service.createGroup({ name: 'Zero Trust Test', budget: '₹500' });
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    const aliceKeys = await generateParticipantKeys();
    const bobKeys = await generateParticipantKeys();
    const carolKeys = await generateParticipantKeys();

    const aRes = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Alice',
      wishlist: 'Tea',
      encPublicKey: aliceKeys.encPublicKeySpki,
      signPublicKey: aliceKeys.signPublicKeySpki,
    });
    const bRes = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Bob',
      wishlist: 'Coffee',
      encPublicKey: bobKeys.encPublicKeySpki,
      signPublicKey: bobKeys.signPublicKeySpki,
    });
    const cRes = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Carol',
      wishlist: 'Books',
      encPublicKey: carolKeys.encPublicKeySpki,
      signPublicKey: carolKeys.signPublicKeySpki,
    });

    const aliceId = (aRes.body as { participantId: string }).participantId;
    const bobId = (bRes.body as { participantId: string }).participantId;
    const carolId = (cRes.body as { participantId: string }).participantId;

    // Privilege escalation: inviteToken cannot trigger draw
    const escalDraw = await service.drawGroup(groupId, { adminToken: inviteToken });
    expect(escalDraw.status).toBe(403);

    // Cross-actor replay: Alice signs a VAULT_SAVE, attacker submits it under Bob's participantId
    const wrapped = await wrapKeyBundleWithPassphrase(aliceKeys, 'pass1234', `${groupId}:${aliceId}`);
    const cipherHash = await sha256Hex(wrapped.aead.ciphertextB64);
    const aliceSig = await signData(
      aliceKeys.signPrivateKeyPkcs8,
      `VAULT_SAVE|${groupId}|${bobId}|${cipherHash}`
    );
    const spoofedVault = await service.saveVault(groupId, {
      participantId: bobId,
      wrappedVault: wrapped,
      signature: aliceSig,
    });
    expect(spoofedVault.status).toBe(403);

    const drawRes = await service.drawGroup(groupId, { adminToken });
    expect(drawRes.status).toBe(200);
    const { rosterHash } = drawRes.body as { rosterHash: string };

    // AAD transplant attack: Alice's envelope cannot be decrypted with Bob's key or wrong AAD
    const envRes = await service.getEnvelope(groupId, aliceId);
    const { encryptedEnvelope, envelopeVersion } = envRes.body as {
      encryptedEnvelope: string;
      envelopeVersion: number;
    };

    await expect(
      decryptEnvelope(bobKeys.encPrivateKeyPkcs8, encryptedEnvelope, {
        roomId: groupId,
        giverId: aliceId,
        edgeVersion: envelopeVersion,
        rosterHash,
      })
    ).rejects.toThrow();

    await expect(
      decryptEnvelope(aliceKeys.encPrivateKeyPkcs8, encryptedEnvelope, {
        roomId: groupId,
        giverId: carolId, // tampered giverId in AAD
        edgeVersion: envelopeVersion,
        rosterHash,
      })
    ).rejects.toThrow();

    // Self-claim attack: dropped participant tries to claim their own handoff
    await service.initiateDropout(groupId, { participantId: aliceId, adminToken });
    const selfClaimSig = await signData(
      aliceKeys.signPrivateKeyPkcs8,
      `HANDOFF_CLAIM|${groupId}|${aliceId}|${aliceId}|${envelopeVersion}`
    );
    const selfClaim = await service.claimHandoff(groupId, {
      dropoutId: aliceId,
      predecessorId: aliceId,
      predecessorEdgeVersion: envelopeVersion,
      signature: selfClaimSig,
    });
    expect(selfClaim.status).toBe(400);

    // Valid decrypt works
    const decrypted = await decryptEnvelope(aliceKeys.encPrivateKeyPkcs8, encryptedEnvelope, {
      roomId: groupId,
      giverId: aliceId,
      edgeVersion: envelopeVersion,
      rosterHash,
    });
    expect(decrypted.recipientId).not.toBe(aliceId);
  });
});
