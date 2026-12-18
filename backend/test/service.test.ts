import { describe, expect, it } from 'vitest';
import {
  decryptEnvelope,
  encryptEnvelope,
  generateParticipantKeys,
  sha256Hex,
  signData,
  verifyAuditChain,
} from '@sss/core';
import { SecretSantaService } from '../src/handlers.js';
import { MemoryRepository } from '../src/repository.js';

describe('SecretSantaService', () => {
  it('enforces adminToken on draw, block, and redraw, and verifies full cooperative handoff + redraw', async () => {
    const repo = new MemoryRepository();
    const service = new SecretSantaService(repo);

    // 1. Create group
    const created = await service.createGroup({
      name: 'Winter Hacks',
      budget: '₹500',
      forbiddenPairs: [{ giverName: 'Alice', recipientName: 'Bob', mutual: true }],
    });
    expect(created.status).toBe(201);
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    // 2. Join 4 participants
    const keys = {
      Alice: await generateParticipantKeys(),
      Bob: await generateParticipantKeys(),
      Carol: await generateParticipantKeys(),
      Dave: await generateParticipantKeys(),
    };
    const ids: Record<string, string> = {};
    for (const [name, bundle] of Object.entries(keys)) {
      const joined = await service.joinGroup(groupId, {
        inviteToken,
        displayName: name,
        wishlist: `${name} wishlist`,
        encPublicKey: bundle.encPublicKeySpki,
        signPublicKey: bundle.signPublicKeySpki,
      });
      expect(joined.status).toBe(201);
      ids[name] = (joined.body as { participantId: string }).participantId;
    }

    // 3. Draw without adminToken -> 403
    const badDraw = await service.drawGroup(groupId, { adminToken: 'wrong' });
    expect(badDraw.status).toBe(403);

    // 4. Draw with adminToken -> 200
    const goodDraw = await service.drawGroup(groupId, { adminToken });
    expect(goodDraw.status).toBe(200);
    const { rosterHash } = goodDraw.body as { rosterHash: string };

    // Decrypt all 4 to find who drew Bob
    const matches: Record<string, { recipientId: string; recipientName: string; wishlist: string }> =
      {};
    for (const [name, pid] of Object.entries(ids)) {
      const envRes = await service.getEnvelope(groupId, pid);
      const { encryptedEnvelope, envelopeVersion } = envRes.body as {
        encryptedEnvelope: string;
        envelopeVersion: number;
      };
      const dec = await decryptEnvelope(keys[name as keyof typeof keys].encPrivateKeyPkcs8, encryptedEnvelope, {
        roomId: groupId,
        giverId: pid,
        edgeVersion: envelopeVersion,
        rosterHash,
      });
      matches[name] = dec;
    }
    expect(matches.Alice.recipientName).not.toBe('Bob');
    expect(matches.Bob.recipientName).not.toBe('Alice');

    const giverToBob = Object.keys(matches).find((n) => matches[n].recipientName === 'Bob')!;
    const giverId = ids[giverToBob];
    const bobId = ids.Bob;

    // 5. Bob initiates dropout (with ECDSA signature) -> Giver claims -> Tampered signature rejected -> Valid fulfill
    const initSig = await signData(
      keys.Bob.signPrivateKeyPkcs8,
      `DROPOUT_INITIATE|${groupId}|${bobId}`
    );
    await service.initiateDropout(groupId, { participantId: bobId, signature: initSig });

    const claimMsg = `HANDOFF_CLAIM|${groupId}|${bobId}|${giverId}|1`;
    const badClaim = await service.claimHandoff(groupId, {
      dropoutId: bobId,
      predecessorId: giverId,
      predecessorEdgeVersion: 1,
      signature: 'invalid-sig',
    });
    expect(badClaim.status).toBe(403);

    const claimSig = await signData(keys[giverToBob as keyof typeof keys].signPrivateKeyPkcs8, claimMsg);
    const goodClaim = await service.claimHandoff(groupId, {
      dropoutId: bobId,
      predecessorId: giverId,
      predecessorEdgeVersion: 1,
      signature: claimSig,
    });
    expect(goodClaim.status).toBe(200);

    const newEnv = await encryptEnvelope(
      keys[giverToBob as keyof typeof keys].encPublicKeySpki,
      {
        protocol: 'ss-sorted/v1',
        roomId: groupId,
        giverId,
        recipientId: matches.Bob.recipientId,
        recipientName: matches.Bob.recipientName,
        wishlist: matches.Bob.wishlist,
        edgeVersion: 2,
        drawnAt: new Date().toISOString(),
      },
      { roomId: groupId, giverId, edgeVersion: 2, rosterHash }
    );
    const fulfillMsg = `HANDOFF_FULFILL|${groupId}|${bobId}|${giverId}|${await sha256Hex(newEnv)}`;
    const fulfillSig = await signData(keys.Bob.signPrivateKeyPkcs8, fulfillMsg);
    const fulfillRes = await service.fulfillHandoff(groupId, {
      dropoutId: bobId,
      newEncryptedEnvelope: newEnv,
      signature: fulfillSig,
    });
    expect(fulfillRes.status).toBe(200);

    // 6. Simulate offline participant -> REPAIR_BLOCKED -> Redraw
    await service.initiateDropout(groupId, { participantId: ids.Carol, adminToken });
    const badBlock = await service.blockDropout(groupId, { dropoutId: ids.Carol, adminToken: 'bad' });
    expect(badBlock.status).toBe(403);

    const blockRes = await service.blockDropout(groupId, { dropoutId: ids.Carol, adminToken });
    expect(blockRes.status).toBe(200);

    const redrawRes = await service.redrawGroup(groupId, { adminToken });
    expect(redrawRes.status).toBe(200);
    expect((redrawRes.body as { envelopesStored: number }).envelopesStored).toBe(2);

    // 7. Verify entire audit chain
    const auditRes = await service.getAuditLog(groupId);
    const { events } = auditRes.body as { events: Parameters<typeof verifyAuditChain>[0] };
    const pubKeys = Object.fromEntries(
      Object.entries(keys).map(([name, bundle]) => [ids[name], bundle.signPublicKeySpki])
    );
    const verification = await verifyAuditChain(events, pubKeys);
    expect(verification.valid).toBe(true);
  });

  it('supports pre-draw rule updates and ECDSA-signed wishlist updates, locking both after draw', async () => {
    const repo = new MemoryRepository();
    const service = new SecretSantaService(repo);

    const created = await service.createGroup({ name: 'Pre-Draw Edits', budget: '₹500' });
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    const keys = {
      Alice: await generateParticipantKeys(),
      Bob: await generateParticipantKeys(),
      Carol: await generateParticipantKeys(),
      Dave: await generateParticipantKeys(),
    };
    const ids: Record<string, string> = {};
    for (const name of ['Alice', 'Bob', 'Carol', 'Dave'] as const) {
      const joined = await service.joinGroup(groupId, {
        inviteToken,
        displayName: name,
        wishlist: `${name} initial`,
        encPublicKey: keys[name].encPublicKeySpki,
        signPublicKey: keys[name].signPublicKeySpki,
      });
      ids[name] = (joined.body as { participantId: string }).participantId;
    }

    const badRule = await service.updateRules(groupId, {
      adminToken: 'wrong',
      forbiddenPairs: [{ giverName: 'Alice', recipientName: 'Bob', mutual: true }],
    });
    expect(badRule.status).toBe(403);

    const goodRule = await service.updateRules(groupId, {
      adminToken,
      forbiddenPairs: [{ giverName: 'Alice', recipientName: 'Bob', mutual: true }],
    });
    expect(goodRule.status).toBe(200);
    expect((goodRule.body as { forbiddenNamePairs: unknown[] }).forbiddenNamePairs).toHaveLength(2);

    const newWish = 'Updated mechanical switches';
    const badWish = await service.updateWishlist(groupId, ids.Alice, {
      wishlist: newWish,
      signature: 'invalid-sig',
    });
    expect(badWish.status).toBe(403);

    const wishHash = await sha256Hex(newWish);
    const wishSig = await signData(
      keys.Alice.signPrivateKeyPkcs8,
      `WISHLIST_UPDATE|${groupId}|${ids.Alice}|${wishHash}`
    );
    const goodWish = await service.updateWishlist(groupId, ids.Alice, {
      wishlist: newWish,
      signature: wishSig,
    });
    expect(goodWish.status).toBe(200);

    // Impossible mutual exclusions for 3 people? No, Alice<->Bob leaves Alice->Carol->Bob->Alice (valid!)
    const drawRes = await service.drawGroup(groupId, { adminToken });
    expect(drawRes.status).toBe(200);
    const { rosterHash } = drawRes.body as { rosterHash: string };

    // Post-draw edits must fail with 409
    const lockedRule = await service.updateRules(groupId, { adminToken, forbiddenPairs: [] });
    expect(lockedRule.status).toBe(409);
    const lockedWish = await service.updateWishlist(groupId, ids.Alice, {
      wishlist: 'Too late',
      signature: wishSig,
    });
    expect(lockedWish.status).toBe(409);

    // Verify Alice's Santa received the updated wishlist
    for (const giverName of ['Bob', 'Carol', 'Dave'] as const) {
      const envRes = await service.getEnvelope(groupId, ids[giverName]);
      const { encryptedEnvelope, envelopeVersion } = envRes.body as {
        encryptedEnvelope: string;
        envelopeVersion: number;
      };
      const payload = await decryptEnvelope(keys[giverName].encPrivateKeyPkcs8, encryptedEnvelope, {
        roomId: groupId,
        giverId: ids[giverName],
        edgeVersion: envelopeVersion,
        rosterHash,
      });
      if (payload.recipientId === ids.Alice) {
        expect(payload.wishlist).toBe(newWish);
      }
    }
  });
});
