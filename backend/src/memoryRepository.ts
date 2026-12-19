import type { AuditEvent, ForbiddenEdge, WrappedVaultKey } from '@sss/core';
import {
  ConflictError,
  NotFoundError,
  type ForbiddenNamePair,
  type GroupRecord,
  type GroupRepository,
  type HandoffRecord,
  type ParticipantRecord,
} from './repositoryTypes.js';

export class MemoryRepository implements GroupRepository {
  private groups = new Map<string, GroupRecord>();
  private participants = new Map<string, Map<string, ParticipantRecord>>();
  private handoffs = new Map<string, Map<string, HandoffRecord>>();
  private audits = new Map<string, AuditEvent[]>();

  async createGroup(group: GroupRecord, initialAudit: AuditEvent): Promise<void> {
    if (this.groups.has(group.groupId)) {
      throw new ConflictError(`Group ${group.groupId} already exists.`);
    }
    this.groups.set(group.groupId, { ...group });
    this.participants.set(group.groupId, new Map());
    this.handoffs.set(group.groupId, new Map());
    this.audits.set(group.groupId, [{ ...initialAudit }]);
  }

  async getGroup(groupId: string): Promise<GroupRecord | null> {
    const g = this.groups.get(groupId);
    return g ? { ...g } : null;
  }

  async addParticipant(
    participant: ParticipantRecord,
    expectedGroupVersion: number,
    audit: AuditEvent
  ): Promise<void> {
    const group = this.groups.get(participant.groupId);
    if (!group) throw new NotFoundError(`Group ${participant.groupId} not found.`);
    if (group.status !== 'OPEN' || group.version !== expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const map = this.participants.get(participant.groupId)!;
    if (map.has(participant.participantId)) {
      throw new ConflictError('Participant already exists.');
    }
    map.set(participant.participantId, { ...participant });
    group.auditHeadHash = audit.eventHash;
    group.auditSequence = audit.sequence;
    group.version += 1;
    this.audits.get(participant.groupId)!.push({ ...audit });
  }

  async listParticipants(groupId: string): Promise<ParticipantRecord[]> {
    const map = this.participants.get(groupId);
    return map ? [...map.values()].map((p) => ({ ...p })) : [];
  }

  async getParticipant(groupId: string, participantId: string): Promise<ParticipantRecord | null> {
    const p = this.participants.get(groupId)?.get(participantId);
    return p ? { ...p } : null;
  }

  async commitDraw(params: {
    groupId: string;
    expectedVersion: number;
    rosterHash: string;
    forbiddenHash: string;
    drawnAt: string;
    envelopes: Array<{ participantId: string; encryptedEnvelope: string }>;
    audit: AuditEvent;
  }): Promise<void> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.status !== 'OPEN' || group.version !== params.expectedVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const map = this.participants.get(params.groupId)!;
    for (const { participantId, encryptedEnvelope } of params.envelopes) {
      const p = map.get(participantId);
      if (p) {
        p.encryptedEnvelope = encryptedEnvelope;
        p.envelopeVersion = 1;
      }
    }
    group.status = 'DRAWN';
    group.rosterHash = params.rosterHash;
    group.forbiddenHash = params.forbiddenHash;
    group.drawnAt = params.drawnAt;
    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });
  }

  async commitRedraw(params: {
    groupId: string;
    expectedVersion: number;
    rosterHash: string;
    forbiddenHash: string;
    drawnAt: string;
    envelopes: Array<{ participantId: string; encryptedEnvelope: string; nextVersion: number }>;
    audit: AuditEvent;
  }): Promise<void> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.status !== 'REPAIR_BLOCKED' || group.version !== params.expectedVersion) {
      throw new ConflictError('Group must be in REPAIR_BLOCKED state to redraw.');
    }
    const map = this.participants.get(params.groupId)!;
    for (const { participantId, encryptedEnvelope, nextVersion } of params.envelopes) {
      const p = map.get(participantId);
      if (p) {
        p.encryptedEnvelope = encryptedEnvelope;
        p.envelopeVersion = nextVersion;
      }
    }
    group.status = 'DRAWN';
    group.rosterHash = params.rosterHash;
    group.forbiddenHash = params.forbiddenHash;
    group.drawnAt = params.drawnAt;
    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });
  }

  async initiateDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    handoff: HandoffRecord;
    audit: AuditEvent;
  }): Promise<void> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.status !== 'DRAWN' || group.version !== params.expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const p = this.participants.get(params.groupId)?.get(params.dropoutId);
    if (!p) throw new NotFoundError('Participant not found.');
    if (p.status !== 'ACTIVE') {
      throw new ConflictError('Participant is not active.');
    }
    p.status = 'DROPOUT_PENDING';
    this.handoffs.get(params.groupId)!.set(params.dropoutId, { ...params.handoff });
    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });
  }

  async blockDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    reason: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<void> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.version !== params.expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const handoff = this.handoffs.get(params.groupId)?.get(params.dropoutId);
    if (!handoff) throw new NotFoundError('Handoff not found.');
    const p = this.participants.get(params.groupId)?.get(params.dropoutId);
    if (p) {
      p.status = 'INACTIVE';
      p.encryptedEnvelope = null;
    }
    handoff.state = 'BLOCKED';
    handoff.reason = params.reason;
    handoff.updatedAt = params.updatedAt;
    group.status = 'REPAIR_BLOCKED';
    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });
  }

  async claimHandoff(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    predecessorId: string;
    predecessorEncPublicKey: string;
    predecessorEdgeVersion: number;
    claimSignature: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<void> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.version !== params.expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const handoff = this.handoffs.get(params.groupId)?.get(params.dropoutId);
    if (!handoff) throw new NotFoundError('Handoff not found.');
    if (handoff.state !== 'PENDING_CLAIM') {
      throw new ConflictError(`Handoff cannot be claimed in state ${handoff.state}.`);
    }
    handoff.state = 'CLAIMED';
    handoff.predecessorId = params.predecessorId;
    handoff.predecessorEncPublicKey = params.predecessorEncPublicKey;
    handoff.predecessorEdgeVersion = params.predecessorEdgeVersion;
    handoff.claimSignature = params.claimSignature;
    handoff.updatedAt = params.updatedAt;
    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });
  }

  async fulfillHandoff(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    predecessorId: string;
    expectedPredecessorEdgeVersion: number;
    newEncryptedEnvelope: string;
    fulfillSignature: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<number> {
    const group = this.groups.get(params.groupId);
    if (!group) throw new NotFoundError(`Group ${params.groupId} not found.`);
    if (group.version !== params.expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const handoff = this.handoffs.get(params.groupId)?.get(params.dropoutId);
    if (!handoff || handoff.state !== 'CLAIMED' || handoff.predecessorId !== params.predecessorId) {
      throw new ConflictError('Handoff is not in CLAIMED state for this predecessor.');
    }
    const dropped = this.participants.get(params.groupId)?.get(params.dropoutId);
    const predecessor = this.participants.get(params.groupId)?.get(params.predecessorId);
    if (!dropped || !predecessor) throw new NotFoundError('Participant not found.');
    if (predecessor.envelopeVersion !== params.expectedPredecessorEdgeVersion) {
      throw new ConflictError('Predecessor edge version changed concurrently.');
    }

    dropped.status = 'INACTIVE';
    dropped.encryptedEnvelope = null;
    dropped.envelopeVersion += 1;

    predecessor.encryptedEnvelope = params.newEncryptedEnvelope;
    predecessor.envelopeVersion += 1;

    handoff.state = 'ACCEPTED';
    handoff.fulfillSignature = params.fulfillSignature;
    handoff.updatedAt = params.updatedAt;

    group.auditHeadHash = params.audit.eventHash;
    group.auditSequence = params.audit.sequence;
    group.version += 1;
    this.audits.get(params.groupId)!.push({ ...params.audit });

    return predecessor.envelopeVersion;
  }

  async listHandoffs(groupId: string): Promise<HandoffRecord[]> {
    const map = this.handoffs.get(groupId);
    return map ? [...map.values()].map((h) => ({ ...h })) : [];
  }

  async getHandoff(groupId: string, dropoutId: string): Promise<HandoffRecord | null> {
    const h = this.handoffs.get(groupId)?.get(dropoutId);
    return h ? { ...h } : null;
  }

  async listAuditEvents(groupId: string): Promise<AuditEvent[]> {
    const list = this.audits.get(groupId);
    return list ? list.map((e) => ({ ...e })) : [];
  }

  async saveWrappedVault(
    groupId: string,
    participantId: string,
    wrappedVault: WrappedVaultKey
  ): Promise<void> {
    const p = this.participants.get(groupId)?.get(participantId);
    if (!p) throw new NotFoundError('Participant not found.');
    p.wrappedVault = wrappedVault;
  }

  async updateForbiddenRules(
    groupId: string,
    expectedVersion: number,
    forbiddenNamePairs: Array<{ giverName: string; recipientName: string }>,
    audit: AuditEvent
  ): Promise<void> {
    const group = this.groups.get(groupId);
    if (!group) throw new NotFoundError(`Group ${groupId} not found.`);
    if (group.status !== 'OPEN' || group.version !== expectedVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    group.forbiddenNamePairs = forbiddenNamePairs.map((p) => ({ ...p }));
    group.auditHeadHash = audit.eventHash;
    group.auditSequence = audit.sequence;
    group.version += 1;
    this.audits.get(groupId)!.push({ ...audit });
  }

  async updateWishlist(
    groupId: string,
    participantId: string,
    expectedGroupVersion: number,
    wishlist: string,
    audit: AuditEvent
  ): Promise<void> {
    const group = this.groups.get(groupId);
    if (!group) throw new NotFoundError(`Group ${groupId} not found.`);
    if (group.status !== 'OPEN' || group.version !== expectedGroupVersion) {
      throw new ConflictError('Group state changed concurrently.');
    }
    const p = this.participants.get(groupId)?.get(participantId);
    if (!p) throw new NotFoundError('Participant not found.');
    p.wishlist = wishlist;
    group.auditHeadHash = audit.eventHash;
    group.auditSequence = audit.sequence;
    group.version += 1;
    this.audits.get(groupId)!.push({ ...audit });
  }
}
