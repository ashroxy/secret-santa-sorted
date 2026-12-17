import { describe, expect, it } from 'vitest';
import {
  generateParticipantKeys,
  signData,
  verifyAuditChain,
} from '@sss/core';
import { SecretSantaService } from '../src/handlers.js';
import {
  ConflictError,
  MemoryRepository,
  ServiceUnavailableError,
  isConditionalTransactionConflict,
  wrapDynamoError,
} from '../src/repository.js';

describe('Edge cases & adversarial security checks', () => {
  it('rejects joinGroup when inviteToken is missing or invalid', async () => {
    const repo = new MemoryRepository();
    const service = new SecretSantaService(repo);
    const created = await service.createGroup({ name: 'Test', budget: '₹500' });
    const { groupId, inviteToken } = created.body as { groupId: string; inviteToken: string };
    const keys = await generateParticipantKeys();

    const missing = await service.joinGroup(groupId, {
      displayName: 'Alice',
      wishlist: 'Book',
      encPublicKey: keys.encPublicKeySpki,
      signPublicKey: keys.signPublicKeySpki,
    });
    expect(missing.status).toBe(403);

    const wrong = await service.joinGroup(groupId, {
      inviteToken: 'tok_wrong',
      displayName: 'Alice',
      wishlist: 'Book',
      encPublicKey: keys.encPublicKeySpki,
      signPublicKey: keys.signPublicKeySpki,
    });
    expect(wrong.status).toBe(403);

    const valid = await service.joinGroup(groupId, {
      inviteToken,
      displayName: 'Alice',
      wishlist: 'Book',
      encPublicKey: keys.encPublicKeySpki,
      signPublicKey: keys.signPublicKeySpki,
    });
    expect(valid.status).toBe(201);
  });

  it('rejects unauthorized initiateDropout and blocks concurrent second dropout', async () => {
    const repo = new MemoryRepository();
    const service = new SecretSantaService(repo);
    const created = await service.createGroup({ name: 'Concurrent Test', budget: '₹500' });
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    const names = ['Alice', 'Bob', 'Carol', 'Dave'];
    const keys: Record<string, Awaited<ReturnType<typeof generateParticipantKeys>>> = {};
    const ids: Record<string, string> = {};
    for (const name of names) {
      keys[name] = await generateParticipantKeys();
      const res = await service.joinGroup(groupId, {
        inviteToken,
        displayName: name,
        wishlist: 'Gift',
        encPublicKey: keys[name].encPublicKeySpki,
        signPublicKey: keys[name].signPublicKeySpki,
      });
      ids[name] = (res.body as { participantId: string }).participantId;
    }

    await service.drawGroup(groupId, { adminToken });

    // Unauthorized dropout without adminToken or ECDSA signature
    const unauth = await service.initiateDropout(groupId, { participantId: ids.Bob });
    expect(unauth.status).toBe(403);

    // Valid dropout by Bob
    const bobSig = await signData(
      keys.Bob.signPrivateKeyPkcs8,
      `DROPOUT_INITIATE|${groupId}|${ids.Bob}`
    );
    const first = await service.initiateDropout(groupId, {
      participantId: ids.Bob,
      signature: bobSig,
    });
    expect(first.status).toBe(200);

    // Concurrent second dropout by Carol while Bob is PENDING_CLAIM -> 409 Conflict
    const concurrent = await service.initiateDropout(groupId, {
      participantId: ids.Carol,
      adminToken,
    });
    expect(concurrent.status).toBe(409);
  });

  it('rejects stale predecessorEdgeVersion on claimHandoff and handles forbidden-pair collision on fulfillHandoff', async () => {
    const repo = new MemoryRepository();
    const service = new SecretSantaService(repo);
    const created = await service.createGroup({ name: 'Collision Test', budget: '₹500' });
    const { groupId, inviteToken, adminToken } = created.body as {
      groupId: string;
      inviteToken: string;
      adminToken: string;
    };

    const keys = {
      Alice: await generateParticipantKeys(),
      Bob: await generateParticipantKeys(),
      Carol: await generateParticipantKeys(),
    };
    const ids: Record<string, string> = {};
    for (const [name, bundle] of Object.entries(keys)) {
      const res = await service.joinGroup(groupId, {
        inviteToken,
        displayName: name,
        wishlist: 'Gift',
        encPublicKey: bundle.encPublicKeySpki,
        signPublicKey: bundle.signPublicKeySpki,
      });
      ids[name] = (res.body as { participantId: string }).participantId;
    }

    await service.drawGroup(groupId, { adminToken });
    await service.initiateDropout(groupId, { participantId: ids.Bob, adminToken });

    // Stale edgeVersion (99 instead of 1) -> 409
    const staleSig = await signData(
      keys.Alice.signPrivateKeyPkcs8,
      `HANDOFF_CLAIM|${groupId}|${ids.Bob}|${ids.Alice}|99`
    );
    const staleClaim = await service.claimHandoff(groupId, {
      dropoutId: ids.Bob,
      predecessorId: ids.Alice,
      predecessorEdgeVersion: 99,
      signature: staleSig,
    });
    expect(staleClaim.status).toBe(409);

    // Valid claim
    const validSig = await signData(
      keys.Alice.signPrivateKeyPkcs8,
      `HANDOFF_CLAIM|${groupId}|${ids.Bob}|${ids.Alice}|1`
    );
    const okClaim = await service.claimHandoff(groupId, {
      dropoutId: ids.Bob,
      predecessorId: ids.Alice,
      predecessorEdgeVersion: 1,
      signature: validSig,
    });
    expect(okClaim.status).toBe(200);

    // B detects A -> C violates forbidden pair -> REPAIR_BLOCKED
    const collisionRes = await service.fulfillHandoff(groupId, {
      dropoutId: ids.Bob,
      violatedForbiddenPair: true,
    });
    expect(collisionRes.status).toBe(200);
    expect((collisionRes.body as { status: string }).status).toBe('REPAIR_BLOCKED');

    // Audit chain remains valid
    const auditRes = await service.getAuditLog(groupId);
    const { events } = auditRes.body as { events: Parameters<typeof verifyAuditChain>[0] };
    const verification = await verifyAuditChain(events);
    expect(verification.valid).toBe(true);
  });

  it('classifies DynamoDB TransactionCanceledException strictly', () => {
    const condTxErr = Object.assign(new Error('Transaction cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [
        { Code: 'None' },
        { Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' },
        { Code: 'None' },
      ],
    });
    expect(isConditionalTransactionConflict(condTxErr)).toBe(true);
    expect(() => wrapDynamoError(condTxErr)).toThrowError(ConflictError);

    // ValidationError inside transaction must NOT be treated as 409 Conflict
    const validationTxErr = Object.assign(new Error('Transaction cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'ValidationError' }],
    });
    expect(isConditionalTransactionConflict(validationTxErr)).toBe(false);
    expect(() => wrapDynamoError(validationTxErr)).toThrowError('Transaction cancelled');

    // ThrottlingException maps to ServiceUnavailableError (503)
    const throttleErr = Object.assign(new Error('Rate exceeded'), {
      name: 'ProvisionedThroughputExceededException',
    });
    expect(() => wrapDynamoError(throttleErr)).toThrowError(ServiceUnavailableError);
  });
});
