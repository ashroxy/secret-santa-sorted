import { createHash, timingSafeEqual } from 'node:crypto';
import {
  GENESIS_HASH,
  SolverError,
  computeAuditEventHash,
  encryptEnvelope,
  importPublicKey,
  importSigningPublicKey,
  sha256Hex,
  solveAssignments,
  verifySignature,
  type AuditEvent,
  type ForbiddenEdge,
  type WrappedVaultKey,
} from '@sss/core';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  type ForbiddenNamePair,
  type GroupRecord,
  type GroupRepository,
} from './repository.js';

export interface ApiResponse {
  status: number;
  body: unknown;
}

function randomId(prefix: string, byteLen = 6): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(byteLen));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function safeTokenEqual(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

async function buildAuditEvent(params: {
  sequence: number;
  prevHash: string;
  eventType: string;
  actorId: string;
  payload: unknown;
  signature?: string;
}): Promise<AuditEvent> {
  const createdAt = new Date().toISOString();
  const payloadHash = await sha256Hex(JSON.stringify(params.payload));
  const eventHash = await computeAuditEventHash({
    sequence: params.sequence,
    eventType: params.eventType,
    actorId: params.actorId,
    payloadHash,
    prevHash: params.prevHash,
    createdAt,
  });
  return {
    sequence: params.sequence,
    eventType: params.eventType,
    actorId: params.actorId,
    payloadHash,
    prevHash: params.prevHash,
    eventHash,
    signature: params.signature ?? 'system',
    createdAt,
  };
}

export class SecretSantaService {
  constructor(private repo: GroupRepository) {}

  async createGroup(input: {
    name?: string;
    budget?: string;
    forbiddenPairs?: Array<{ giverName: string; recipientName: string; mutual?: boolean }>;
  }): Promise<ApiResponse> {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const budget = typeof input?.budget === 'string' ? input.budget.trim() : '';
    if (!name || !budget) {
      return { status: 400, body: { error: 'Group name and budget are required.' } };
    }
    if (name.length > 80 || budget.length > 40) {
      return { status: 400, body: { error: 'Group name or budget exceeds maximum length.' } };
    }
    if (input.forbiddenPairs !== undefined && !Array.isArray(input.forbiddenPairs)) {
      return { status: 400, body: { error: 'forbiddenPairs must be an array.' } };
    }
    if ((input.forbiddenPairs?.length ?? 0) > 100) {
      return { status: 400, body: { error: 'Too many forbidden pairs (max 100).' } };
    }

    const forbiddenNamePairs: ForbiddenNamePair[] = [];
    const seen = new Set<string>();
    const addPair = (g: string, r: string) => {
      const key = `${g.toLowerCase()}->${r.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      forbiddenNamePairs.push({ giverName: g, recipientName: r });
    };
    for (const pair of input.forbiddenPairs ?? []) {
      const giverName = typeof pair?.giverName === 'string' ? pair.giverName.trim() : '';
      const recipientName = typeof pair?.recipientName === 'string' ? pair.recipientName.trim() : '';
      if (!giverName || !recipientName || giverName.toLowerCase() === recipientName.toLowerCase()) {
        continue;
      }
      addPair(giverName, recipientName);
      if (pair.mutual) addPair(recipientName, giverName);
    }

    const groupId = randomId('grp');
    const inviteToken = randomId('tok', 16);
    const adminToken = randomId('adm', 16);
    const createdAt = new Date().toISOString();

    const initialAudit = await buildAuditEvent({
      sequence: 1,
      prevHash: GENESIS_HASH,
      eventType: 'ROOM_CREATED',
      actorId: 'system',
      payload: { groupId, name, budget, forbiddenCount: forbiddenNamePairs.length },
    });

    const group: GroupRecord = {
      groupId,
      name,
      budget,
      inviteToken,
      adminToken,
      forbiddenPairs: [],
      forbiddenNamePairs,
      status: 'OPEN',
      auditHeadHash: initialAudit.eventHash,
      auditSequence: 1,
      createdAt,
      expiresAt: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
      version: 1,
    };

    await this.repo.createGroup(group, initialAudit);

    return {
      status: 201,
      body: {
        groupId,
        name,
        budget,
        inviteToken,
        adminToken,
        status: 'OPEN',
        forbiddenNamePairs,
        auditHeadHash: initialAudit.eventHash,
        createdAt,
      },
    };
  }

  async getGroup(groupId: string): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) {
      return { status: 404, body: { error: 'Group not found.' } };
    }
    const [participants, handoffs] = await Promise.all([
      this.repo.listParticipants(groupId),
      this.repo.listHandoffs(groupId),
    ]);

    return {
      status: 200,
      body: {
        groupId: group.groupId,
        name: group.name,
        budget: group.budget,
        status: group.status,
        forbiddenNamePairs: group.forbiddenNamePairs,
        rosterHash: group.rosterHash,
        forbiddenHash: group.forbiddenHash,
        auditHeadHash: group.auditHeadHash,
        auditSequence: group.auditSequence,
        createdAt: group.createdAt,
        drawnAt: group.drawnAt,
        version: group.version,
        participants: participants.map((p) => ({
          participantId: p.participantId,
          displayName: p.displayName,
          status: p.status,
          encPublicKey: p.encPublicKey,
          signPublicKey: p.signPublicKey,
          hasEnvelope: p.encryptedEnvelope !== null,
          envelopeVersion: p.envelopeVersion,
          joinedAt: p.joinedAt,
        })),
        handoffs,
      },
    };
  }

  async joinGroup(
    groupId: string,
    input: {
      inviteToken?: string;
      displayName?: string;
      wishlist?: string;
      encPublicKey?: string;
      signPublicKey?: string;
    }
  ): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (group.status !== 'OPEN') {
      return { status: 409, body: { error: 'Group has already been drawn.' } };
    }
    if (!safeTokenEqual(input.inviteToken, group.inviteToken)) {
      return { status: 403, body: { error: 'Valid inviteToken is required.' } };
    }

    const displayName = input.displayName?.trim();
    const wishlist = input.wishlist?.trim() ?? '';
    const encPublicKey = input.encPublicKey?.trim();
    const signPublicKey = input.signPublicKey?.trim();
    if (!displayName || !encPublicKey || !signPublicKey) {
      return {
        status: 400,
        body: { error: 'displayName, encPublicKey, and signPublicKey are required.' },
      };
    }
    if (
      displayName.length > 60 ||
      wishlist.length > 1000 ||
      encPublicKey.length > 2048 ||
      signPublicKey.length > 2048
    ) {
      return { status: 400, body: { error: 'Participant field exceeds maximum allowed length.' } };
    }

    try {
      await Promise.all([importPublicKey(encPublicKey), importSigningPublicKey(signPublicKey)]);
    } catch {
      return { status: 400, body: { error: 'Invalid encPublicKey or signPublicKey SPKI format.' } };
    }

    const existing = await this.repo.listParticipants(groupId);
    if (existing.length >= 95) {
      return { status: 409, body: { error: 'Group has reached the maximum of 95 participants.' } };
    }
    if (existing.some((p) => p.displayName.toLowerCase() === displayName.toLowerCase())) {
      return {
        status: 409,
        body: { error: `Participant "${displayName}" is already in this group.` },
      };
    }

    const participantId = randomId('prt');
    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'MEMBER_JOINED',
      actorId: participantId,
      payload: { participantId, displayName, encPublicKey },
    });

    await this.repo.addParticipant(
      {
        groupId,
        participantId,
        displayName,
        wishlist,
        encPublicKey,
        signPublicKey,
        encryptedEnvelope: null,
        envelopeVersion: 0,
        status: 'ACTIVE',
        joinedAt: new Date().toISOString(),
      },
      group.version,
      audit
    );

    return {
      status: 201,
      body: {
        groupId,
        participantId,
        displayName,
        status: 'ACTIVE',
      },
    };
  }

  async drawGroup(
    groupId: string,
    input?: { adminToken?: string; extraForbiddenPairs?: ForbiddenEdge[] }
  ): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (!safeTokenEqual(input?.adminToken, group.adminToken)) {
      return { status: 403, body: { error: 'Valid organizer adminToken is required to draw.' } };
    }
    if (group.status !== 'OPEN') {
      return { status: 409, body: { error: 'Group has already been drawn.' } };
    }

    const participants = (await this.repo.listParticipants(groupId)).filter(
      (p) => p.status === 'ACTIVE'
    );
    const byId = new Map(participants.map((p) => [p.participantId, p]));
    const byName = new Map(participants.map((p) => [p.displayName.toLowerCase(), p]));

    const forbiddenPairs: ForbiddenEdge[] = [
      ...group.forbiddenPairs,
      ...(input?.extraForbiddenPairs ?? []),
    ];
    for (const pair of group.forbiddenNamePairs) {
      const giver = byName.get(pair.giverName.toLowerCase());
      const recipient = byName.get(pair.recipientName.toLowerCase());
      if (giver && recipient) {
        forbiddenPairs.push({
          giverId: giver.participantId,
          recipientId: recipient.participantId,
        });
      }
    }

    try {
      const sortedIds = participants.map((p) => p.participantId).sort();
      const [rosterHash, forbiddenHash] = await Promise.all([
        sha256Hex(sortedIds.join(',')),
        sha256Hex(JSON.stringify(forbiddenPairs)),
      ]);

      // Solve cycle in memory, encrypt each edge for giver's public key, then discard plaintext immediately
      const assignments = solveAssignments(sortedIds, forbiddenPairs);
      const drawnAt = new Date().toISOString();

      const envelopes = await Promise.all(
        Object.entries(assignments).map(async ([giverId, recipientId]) => {
          const giver = byId.get(giverId)!;
          const recipient = byId.get(recipientId)!;
          const encryptedEnvelope = await encryptEnvelope(
            giver.encPublicKey,
            {
              protocol: 'ss-sorted/v1',
              roomId: groupId,
              giverId,
              recipientId: recipient.participantId,
              recipientName: recipient.displayName,
              wishlist: recipient.wishlist,
              edgeVersion: 1,
              drawnAt,
            },
            { roomId: groupId, giverId, edgeVersion: 1, rosterHash }
          );
          return { participantId: giverId, encryptedEnvelope };
        })
      );

      const audit = await buildAuditEvent({
        sequence: group.auditSequence + 1,
        prevHash: group.auditHeadHash,
        eventType: 'DRAW_COMPLETED',
        actorId: 'system',
        payload: {
          rosterHash,
          forbiddenHash,
          envelopesCount: envelopes.length,
          drawnAt,
        },
      });

      await this.repo.commitDraw({
        groupId,
        expectedVersion: group.version,
        rosterHash,
        forbiddenHash,
        drawnAt,
        envelopes,
        audit,
      });

      return {
        status: 200,
        body: {
          groupId,
          status: 'DRAWN',
          drawnAt,
          rosterHash,
          forbiddenHash,
          envelopesStored: envelopes.length,
        },
      };
    } catch (err) {
      if (err instanceof SolverError) {
        return { status: 422, body: { error: err.message, code: err.code } };
      }
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async redrawGroup(
    groupId: string,
    input?: { adminToken?: string }
  ): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (!safeTokenEqual(input?.adminToken, group.adminToken)) {
      return { status: 403, body: { error: 'Valid organizer adminToken is required to redraw.' } };
    }
    if (group.status !== 'REPAIR_BLOCKED') {
      return { status: 409, body: { error: 'Group must be in REPAIR_BLOCKED state to redraw.' } };
    }

    const participants = (await this.repo.listParticipants(groupId)).filter(
      (p) => p.status === 'ACTIVE'
    );
    const byId = new Map(participants.map((p) => [p.participantId, p]));
    const byName = new Map(participants.map((p) => [p.displayName.toLowerCase(), p]));

    const forbiddenPairs: ForbiddenEdge[] = [...group.forbiddenPairs];
    for (const pair of group.forbiddenNamePairs) {
      const giver = byName.get(pair.giverName.toLowerCase());
      const recipient = byName.get(pair.recipientName.toLowerCase());
      if (giver && recipient) {
        forbiddenPairs.push({
          giverId: giver.participantId,
          recipientId: recipient.participantId,
        });
      }
    }

    try {
      const sortedIds = participants.map((p) => p.participantId).sort();
      const [rosterHash, forbiddenHash] = await Promise.all([
        sha256Hex(sortedIds.join(',')),
        sha256Hex(JSON.stringify(forbiddenPairs)),
      ]);

      const assignments = solveAssignments(sortedIds, forbiddenPairs);
      const drawnAt = new Date().toISOString();

      const envelopes = await Promise.all(
        Object.entries(assignments).map(async ([giverId, recipientId]) => {
          const giver = byId.get(giverId)!;
          const recipient = byId.get(recipientId)!;
          const nextVersion = giver.envelopeVersion + 1;
          const encryptedEnvelope = await encryptEnvelope(
            giver.encPublicKey,
            {
              protocol: 'ss-sorted/v1',
              roomId: groupId,
              giverId,
              recipientId: recipient.participantId,
              recipientName: recipient.displayName,
              wishlist: recipient.wishlist,
              edgeVersion: nextVersion,
              drawnAt,
            },
            { roomId: groupId, giverId, edgeVersion: nextVersion, rosterHash }
          );
          return { participantId: giverId, encryptedEnvelope, nextVersion };
        })
      );

      const audit = await buildAuditEvent({
        sequence: group.auditSequence + 1,
        prevHash: group.auditHeadHash,
        eventType: 'ROUND_REDRAWN',
        actorId: 'system',
        payload: { rosterHash, forbiddenHash, envelopesCount: envelopes.length, drawnAt },
      });

      await this.repo.commitRedraw({
        groupId,
        expectedVersion: group.version,
        rosterHash,
        forbiddenHash,
        drawnAt,
        envelopes,
        audit,
      });

      return {
        status: 200,
        body: {
          groupId,
          status: 'DRAWN',
          drawnAt,
          rosterHash,
          forbiddenHash,
          envelopesStored: envelopes.length,
        },
      };
    } catch (err) {
      if (err instanceof SolverError) {
        return { status: 422, body: { error: err.message, code: err.code } };
      }
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async initiateDropout(
    groupId: string,
    input: { participantId?: string; adminToken?: string; signature?: string }
  ): Promise<ApiResponse> {
    const dropoutId = input.participantId?.trim();
    if (!dropoutId) return { status: 400, body: { error: 'participantId is required.' } };

    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (group.status !== 'DRAWN') {
      return { status: 409, body: { error: 'Group must be in DRAWN state.' } };
    }

    const target = await this.repo.getParticipant(groupId, dropoutId);
    if (!target) return { status: 404, body: { error: 'Participant not found.' } };

    const isAdmin = safeTokenEqual(input.adminToken, group.adminToken);
    const hasValidSig = input.signature
      ? await verifySignature(
          target.signPublicKey,
          `DROPOUT_INITIATE|${groupId}|${dropoutId}`,
          input.signature
        )
      : false;
    if (!isAdmin && !hasValidSig) {
      return {
        status: 403,
        body: { error: 'Dropout requires organizer adminToken or participant ECDSA signature.' },
      };
    }

    const handoffs = await this.repo.listHandoffs(groupId);
    if (handoffs.some((h) => h.state === 'PENDING_CLAIM' || h.state === 'CLAIMED')) {
      return {
        status: 409,
        body: { error: 'Another dropout handoff is already in progress.' },
      };
    }

    const participants = await this.repo.listParticipants(groupId);
    const activeCount = participants.filter((p) => p.status === 'ACTIVE').length;
    if (activeCount <= 2) {
      return {
        status: 422,
        body: { error: 'Cannot drop out: at least 2 active participants must remain.' },
      };
    }

    const updatedAt = new Date().toISOString();
    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'DROPOUT_INITIATED',
      actorId: dropoutId,
      payload: { dropoutId, state: 'PENDING_CLAIM' },
    });

    try {
      await this.repo.initiateDropout({
        groupId,
        expectedGroupVersion: group.version,
        dropoutId,
        handoff: {
          groupId,
          dropoutId,
          state: 'PENDING_CLAIM',
          updatedAt,
        },
        audit,
      });
      return { status: 200, body: { groupId, dropoutId, state: 'PENDING_CLAIM' } };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async blockDropout(
    groupId: string,
    input: { dropoutId?: string; reason?: string; adminToken?: string; bypassAdminCheck?: boolean }
  ): Promise<ApiResponse> {
    const dropoutId = input.dropoutId?.trim();
    const reason =
      input.reason?.trim() || 'Dropped participant is offline; no recovery key exists on server.';
    if (!dropoutId) return { status: 400, body: { error: 'dropoutId is required.' } };

    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (!input.bypassAdminCheck && !safeTokenEqual(input.adminToken, group.adminToken)) {
      return { status: 403, body: { error: 'Valid organizer adminToken is required.' } };
    }

    const updatedAt = new Date().toISOString();
    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'REPAIR_BLOCKED',
      actorId: 'system',
      payload: { dropoutId, reason },
    });

    try {
      await this.repo.blockDropout({
        groupId,
        expectedGroupVersion: group.version,
        dropoutId,
        reason,
        updatedAt,
        audit,
      });
      return { status: 200, body: { groupId, dropoutId, state: 'BLOCKED', status: 'REPAIR_BLOCKED', reason } };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async claimHandoff(
    groupId: string,
    input: {
      dropoutId?: string;
      predecessorId?: string;
      predecessorEdgeVersion?: number;
      signature?: string;
    }
  ): Promise<ApiResponse> {
    const { dropoutId, predecessorId, predecessorEdgeVersion, signature } = input;
    if (!dropoutId || !predecessorId || !predecessorEdgeVersion || !signature) {
      return {
        status: 400,
        body: { error: 'dropoutId, predecessorId, predecessorEdgeVersion, and signature are required.' },
      };
    }
    if (predecessorId === dropoutId) {
      return {
        status: 400,
        body: { error: 'A participant cannot claim their own dropout handoff.' },
      };
    }

    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };

    const predecessor = await this.repo.getParticipant(groupId, predecessorId);
    if (!predecessor) return { status: 404, body: { error: 'Predecessor not found.' } };
    if (predecessor.status !== 'ACTIVE') {
      return { status: 409, body: { error: 'Predecessor is not active.' } };
    }
    if (predecessorEdgeVersion !== predecessor.envelopeVersion) {
      return {
        status: 409,
        body: { error: 'Predecessor edge version is stale. Refresh and try again.' },
      };
    }

    const claimMsg = `HANDOFF_CLAIM|${groupId}|${dropoutId}|${predecessorId}|${predecessorEdgeVersion}`;
    const validSig = await verifySignature(predecessor.signPublicKey, claimMsg, signature);
    if (!validSig) {
      return { status: 403, body: { error: 'Invalid ECDSA signature on HANDOFF_CLAIM.' } };
    }

    const updatedAt = new Date().toISOString();
    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'HANDOFF_CLAIMED',
      actorId: predecessorId,
      payload: { dropoutId, predecessorId, predecessorEdgeVersion, claimSignature: signature },
    });

    try {
      await this.repo.claimHandoff({
        groupId,
        expectedGroupVersion: group.version,
        dropoutId,
        predecessorId,
        predecessorEncPublicKey: predecessor.encPublicKey,
        predecessorEdgeVersion,
        claimSignature: signature,
        updatedAt,
        audit,
      });
      return { status: 200, body: { groupId, dropoutId, state: 'CLAIMED', predecessorId } };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async fulfillHandoff(
    groupId: string,
    input: {
      dropoutId?: string;
      newEncryptedEnvelope?: string;
      signature?: string;
      violatedForbiddenPair?: boolean;
    }
  ): Promise<ApiResponse> {
    const { dropoutId, newEncryptedEnvelope, signature, violatedForbiddenPair } = input;
    if (!dropoutId) return { status: 400, body: { error: 'dropoutId is required.' } };

    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };

    const handoff = await this.repo.getHandoff(groupId, dropoutId);
    if (!handoff || handoff.state !== 'CLAIMED' || !handoff.predecessorId) {
      return { status: 409, body: { error: 'Handoff must be in CLAIMED state before fulfillment.' } };
    }

    if (violatedForbiddenPair) {
      return this.blockDropout(groupId, {
        dropoutId,
        reason: 'Splicing A -> C would violate a forbidden pair rule. A fresh redraw is required.',
        bypassAdminCheck: true,
      });
    }

    if (!newEncryptedEnvelope || !signature) {
      return { status: 400, body: { error: 'newEncryptedEnvelope and signature are required.' } };
    }

    const dropped = await this.repo.getParticipant(groupId, dropoutId);
    if (!dropped) return { status: 404, body: { error: 'Dropped participant not found.' } };

    const newCipherHash = await sha256Hex(newEncryptedEnvelope);
    const fulfillMsg = `HANDOFF_FULFILL|${groupId}|${dropoutId}|${handoff.predecessorId}|${newCipherHash}`;
    const validSig = await verifySignature(dropped.signPublicKey, fulfillMsg, signature);
    if (!validSig) {
      return { status: 403, body: { error: 'Invalid ECDSA signature on HANDOFF_FULFILL.' } };
    }

    const updatedAt = new Date().toISOString();
    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'HANDOFF_ACCEPTED',
      actorId: dropoutId,
      payload: {
        dropoutId,
        predecessorId: handoff.predecessorId,
        newCipherHash,
        rotatedEnvelopesCount: 1,
        fulfillSignature: signature,
      },
    });

    try {
      const updatedEnvelopeVersion = await this.repo.fulfillHandoff({
        groupId,
        expectedGroupVersion: group.version,
        dropoutId,
        predecessorId: handoff.predecessorId,
        expectedPredecessorEdgeVersion: handoff.predecessorEdgeVersion!,
        newEncryptedEnvelope,
        fulfillSignature: signature,
        updatedAt,
        audit,
      });
      return {
        status: 200,
        body: {
          groupId,
          dropoutId,
          affectedGiverId: handoff.predecessorId,
          rotatedEnvelopesCount: 1,
          updatedEnvelopeVersion,
          state: 'ACCEPTED',
        },
      };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
      throw err;
    }
  }

  async getEnvelope(groupId: string, participantId: string): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    const participant = await this.repo.getParticipant(groupId, participantId);
    if (!participant) return { status: 404, body: { error: 'Participant not found.' } };

    return {
      status: 200,
      body: {
        groupId,
        participantId: participant.participantId,
        displayName: participant.displayName,
        status: participant.status,
        groupStatus: group.status,
        budget: group.budget,
        groupName: group.name,
        rosterHash: group.rosterHash ?? '',
        envelopeVersion: participant.envelopeVersion,
        encryptedEnvelope: participant.encryptedEnvelope,
      },
    };
  }

  async getAuditLog(groupId: string): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    const events = await this.repo.listAuditEvents(groupId);
    return {
      status: 200,
      body: {
        groupId,
        auditHeadHash: group.auditHeadHash,
        events,
      },
    };
  }

  async saveVault(
    groupId: string,
    input: { participantId?: string; wrappedVault?: WrappedVaultKey; signature?: string }
  ): Promise<ApiResponse> {
    const { participantId, wrappedVault, signature } = input;
    if (!participantId || !wrappedVault?.aead?.ciphertextB64 || !signature) {
      return {
        status: 400,
        body: { error: 'participantId, wrappedVault, and signature are required.' },
      };
    }

    const participant = await this.repo.getParticipant(groupId, participantId);
    if (!participant) return { status: 404, body: { error: 'Participant not found.' } };

    const cipherHash = await sha256Hex(wrappedVault.aead.ciphertextB64);
    const msg = `VAULT_SAVE|${groupId}|${participantId}|${cipherHash}`;
    const valid = await verifySignature(participant.signPublicKey, msg, signature);
    if (!valid) {
      return { status: 403, body: { error: 'Invalid ECDSA signature on VAULT_SAVE.' } };
    }

    await this.repo.saveWrappedVault(groupId, participantId, wrappedVault);
    return { status: 200, body: { groupId, participantId, saved: true } };
  }

  async getVault(groupId: string, participantId: string): Promise<ApiResponse> {
    const participant = await this.repo.getParticipant(groupId, participantId);
    if (!participant) return { status: 404, body: { error: 'Participant not found.' } };
    if (!participant.wrappedVault) {
      return { status: 404, body: { error: 'No cloud vault backup found for this participant.' } };
    }
    return {
      status: 200,
      body: {
        groupId,
        participantId,
        wrappedVault: participant.wrappedVault,
      },
    };
  }

  async updateRules(
    groupId: string,
    input: {
      adminToken?: string;
      forbiddenPairs?: Array<{ giverName: string; recipientName: string; mutual?: boolean }>;
    }
  ): Promise<ApiResponse> {
    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (!safeTokenEqual(input.adminToken, group.adminToken)) {
      return { status: 403, body: { error: 'Invalid admin token.' } };
    }
    if (group.status !== 'OPEN') {
      return { status: 409, body: { error: 'Rules are locked once the draw has started.' } };
    }

    const forbiddenNamePairs: ForbiddenNamePair[] = [];
    const seen = new Set<string>();
    const addPair = (g: string, r: string) => {
      const key = `${g.toLowerCase()}->${r.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      forbiddenNamePairs.push({ giverName: g, recipientName: r });
    };

    for (const pair of input.forbiddenPairs ?? []) {
      const giverName = pair.giverName?.trim();
      const recipientName = pair.recipientName?.trim();
      if (!giverName || !recipientName || giverName.toLowerCase() === recipientName.toLowerCase()) {
        continue;
      }
      addPair(giverName, recipientName);
      if (pair.mutual) addPair(recipientName, giverName);
    }

    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'RULES_UPDATED',
      actorId: 'organizer',
      payload: { groupId, forbiddenCount: forbiddenNamePairs.length },
    });

    try {
      await this.repo.updateForbiddenRules(groupId, group.version, forbiddenNamePairs, audit);
      return { status: 200, body: { groupId, forbiddenNamePairs } };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      throw err;
    }
  }

  async updateWishlist(
    groupId: string,
    participantId: string,
    input: { wishlist?: string; signature?: string }
  ): Promise<ApiResponse> {
    const wishlist = input.wishlist?.trim();
    if (!wishlist || !input.signature) {
      return { status: 400, body: { error: 'wishlist and signature are required.' } };
    }

    const group = await this.repo.getGroup(groupId);
    if (!group) return { status: 404, body: { error: 'Group not found.' } };
    if (group.status !== 'OPEN') {
      return { status: 409, body: { error: 'Wishlists are locked once the draw is sealed.' } };
    }

    const participant = await this.repo.getParticipant(groupId, participantId);
    if (!participant) return { status: 404, body: { error: 'Participant not found.' } };
    if (participant.status !== 'ACTIVE') {
      return { status: 409, body: { error: 'Only active participants can update their wishlist.' } };
    }

    const wishlistHash = await sha256Hex(wishlist);
    const msg = `WISHLIST_UPDATE|${groupId}|${participantId}|${wishlistHash}`;
    const valid = await verifySignature(participant.signPublicKey, msg, input.signature);
    if (!valid) {
      return { status: 403, body: { error: 'Invalid ECDSA signature on WISHLIST_UPDATE.' } };
    }

    const audit = await buildAuditEvent({
      sequence: group.auditSequence + 1,
      prevHash: group.auditHeadHash,
      eventType: 'WISHLIST_UPDATED',
      actorId: participantId,
      payload: { groupId, participantId, wishlistHash, actorSignature: input.signature },
    });

    try {
      await this.repo.updateWishlist(groupId, participantId, group.version, wishlist, audit);
      return { status: 200, body: { groupId, participantId, updated: true } };
    } catch (err) {
      if (err instanceof ConflictError) return { status: 409, body: { error: err.message } };
      throw err;
    }
  }
}
