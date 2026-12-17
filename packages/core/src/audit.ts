import { sha256Hex, verifySignature } from './crypto.js';
import type { AuditEvent } from './types.js';

export const GENESIS_HASH = '0'.repeat(64);

export async function computeAuditEventHash(params: {
  sequence: number;
  eventType: string;
  actorId: string;
  payloadHash: string;
  prevHash: string;
  createdAt: string;
}): Promise<string> {
  const canonical = [
    params.sequence,
    params.eventType,
    params.actorId,
    params.payloadHash,
    params.prevHash,
    params.createdAt,
  ].join('|');
  return sha256Hex(canonical);
}

export interface AuditVerificationResult {
  valid: boolean;
  checkedCount: number;
  brokenAtSequence?: number;
  reason?: string;
}

/**
 * Verifies the entire SHA-256 hash chain and (when signer public keys are provided)
 * the ECDSA P-256 signatures of participant-signed events.
 */
export async function verifyAuditChain(
  events: AuditEvent[],
  publicKeysByActor: Record<string, string> = {}
): Promise<AuditVerificationResult> {
  let expectedPrev = GENESIS_HASH;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.sequence !== i + 1) {
      return {
        valid: false,
        checkedCount: i,
        brokenAtSequence: ev.sequence,
        reason: `Expected sequence ${i + 1}, got ${ev.sequence}`,
      };
    }
    if (ev.prevHash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: i,
        brokenAtSequence: ev.sequence,
        reason: `prevHash mismatch at sequence ${ev.sequence}`,
      };
    }

    const recomputed = await computeAuditEventHash({
      sequence: ev.sequence,
      eventType: ev.eventType,
      actorId: ev.actorId,
      payloadHash: ev.payloadHash,
      prevHash: ev.prevHash,
      createdAt: ev.createdAt,
    });
    if (recomputed !== ev.eventHash) {
      return {
        valid: false,
        checkedCount: i,
        brokenAtSequence: ev.sequence,
        reason: `eventHash mismatch at sequence ${ev.sequence}`,
      };
    }

    const pubKey = publicKeysByActor[ev.actorId];
    if (pubKey && ev.signature && ev.signature !== 'system') {
      const ok = await verifySignature(pubKey, ev.eventHash, ev.signature);
      if (!ok) {
        return {
          valid: false,
          checkedCount: i,
          brokenAtSequence: ev.sequence,
          reason: `Invalid ECDSA signature at sequence ${ev.sequence}`,
        };
      }
    }

    expectedPrev = ev.eventHash;
  }

  return { valid: true, checkedCount: events.length };
}
