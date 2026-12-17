import { describe, expect, it } from 'vitest';
import { GENESIS_HASH, computeAuditEventHash, verifyAuditChain } from '../src/audit.js';
import { generateParticipantKeys, sha256Hex, signData } from '../src/crypto.js';
import type { AuditEvent } from '../src/types.js';

describe('SHA-256 hash-chained audit log', () => {
  it('verifies a valid signed chain and detects tampering', async () => {
    const alice = await generateParticipantKeys();
    const createdAt = '2026-12-17T19:00:00.000Z';

    const payload1 = await sha256Hex('room_created');
    const hash1 = await computeAuditEventHash({
      sequence: 1,
      eventType: 'ROOM_CREATED',
      actorId: 'system',
      payloadHash: payload1,
      prevHash: GENESIS_HASH,
      createdAt,
    });

    const payload2 = await sha256Hex('member_joined:alice');
    const hash2 = await computeAuditEventHash({
      sequence: 2,
      eventType: 'MEMBER_JOINED',
      actorId: 'prt_alice',
      payloadHash: payload2,
      prevHash: hash1,
      createdAt,
    });
    const sig2 = await signData(alice.signPrivateKeyPkcs8, hash2);

    const events: AuditEvent[] = [
      {
        sequence: 1,
        eventType: 'ROOM_CREATED',
        actorId: 'system',
        payloadHash: payload1,
        prevHash: GENESIS_HASH,
        eventHash: hash1,
        signature: 'system',
        createdAt,
      },
      {
        sequence: 2,
        eventType: 'MEMBER_JOINED',
        actorId: 'prt_alice',
        payloadHash: payload2,
        prevHash: hash1,
        eventHash: hash2,
        signature: sig2,
        createdAt,
      },
    ];

    const ok = await verifyAuditChain(events, { prt_alice: alice.signPublicKeySpki });
    expect(ok).toEqual({ valid: true, checkedCount: 2 });

    // Tamper with payloadHash of event 1
    const tampered = structuredClone(events);
    tampered[0].payloadHash = await sha256Hex('tampered');
    const bad = await verifyAuditChain(tampered, { prt_alice: alice.signPublicKeySpki });
    expect(bad.valid).toBe(false);
    expect(bad.brokenAtSequence).toBe(1);
  });
});
