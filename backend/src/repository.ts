import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { AuditEvent, ForbiddenEdge, WrappedVaultKey } from '@sss/core';

export type GroupStatus = 'OPEN' | 'DRAWN' | 'REPAIR_BLOCKED';
export type ParticipantStatus = 'ACTIVE' | 'DROPOUT_PENDING' | 'INACTIVE';
export type HandoffState = 'PENDING_CLAIM' | 'CLAIMED' | 'ACCEPTED' | 'BLOCKED';

export interface ForbiddenNamePair {
  giverName: string;
  recipientName: string;
}

export interface GroupRecord {
  groupId: string;
  name: string;
  budget: string;
  inviteToken: string;
  adminToken: string;
  forbiddenPairs: ForbiddenEdge[];
  forbiddenNamePairs: ForbiddenNamePair[];
  status: GroupStatus;
  rosterHash?: string;
  forbiddenHash?: string;
  auditHeadHash: string;
  auditSequence: number;
  createdAt: string;
  drawnAt?: string;
  expiresAt?: number;
  version: number;
}

export interface ParticipantRecord {
  groupId: string;
  participantId: string;
  displayName: string;
  wishlist: string;
  encPublicKey: string;
  signPublicKey: string;
  encryptedEnvelope: string | null;
  wrappedVault?: WrappedVaultKey;
  envelopeVersion: number;
  status: ParticipantStatus;
  joinedAt: string;
}

export interface HandoffRecord {
  groupId: string;
  dropoutId: string;
  state: HandoffState;
  predecessorId?: string;
  predecessorEncPublicKey?: string;
  predecessorEdgeVersion?: number;
  claimSignature?: string;
  fulfillSignature?: string;
  reason?: string;
  updatedAt: string;
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ServiceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceUnavailableError';
  }
}

interface AwsDynamoError extends Error {
  name: string;
  CancellationReasons?: Array<{ Code?: string; Message?: string }>;
}

export function isConditionalTransactionConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const err = error as AwsDynamoError;
  if (err.name !== 'TransactionCanceledException') return false;
  if (!Array.isArray(err.CancellationReasons) || err.CancellationReasons.length === 0) {
    return false;
  }
  const codes = err.CancellationReasons.map((r) => r.Code).filter(
    (c): c is string => typeof c === 'string'
  );
  return (
    codes.includes('ConditionalCheckFailed') &&
    codes.every((c) => c === 'None' || c === 'ConditionalCheckFailed')
  );
}

export function wrapDynamoError(error: unknown): never {
  if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
    throw new ConflictError('The resource state changed concurrently.');
  }
  if (isConditionalTransactionConflict(error)) {
    throw new ConflictError('The room state changed before this operation completed.');
  }
  if (
    error instanceof Error &&
    (error.name === 'ProvisionedThroughputExceededException' ||
      error.name === 'ThrottlingException' ||
      error.name === 'RequestLimitExceeded')
  ) {
    throw new ServiceUnavailableError('Temporary database contention. Retry shortly.');
  }
  throw error;
}

export interface GroupRepository {
  createGroup(group: GroupRecord, initialAudit: AuditEvent): Promise<void>;
  getGroup(groupId: string): Promise<GroupRecord | null>;
  addParticipant(
    participant: ParticipantRecord,
    expectedGroupVersion: number,
    audit: AuditEvent
  ): Promise<void>;
  listParticipants(groupId: string): Promise<ParticipantRecord[]>;
  getParticipant(groupId: string, participantId: string): Promise<ParticipantRecord | null>;
  commitDraw(params: {
    groupId: string;
    expectedVersion: number;
    rosterHash: string;
    forbiddenHash: string;
    drawnAt: string;
    envelopes: Array<{ participantId: string; encryptedEnvelope: string }>;
    audit: AuditEvent;
  }): Promise<void>;
  commitRedraw(params: {
    groupId: string;
    expectedVersion: number;
    rosterHash: string;
    forbiddenHash: string;
    drawnAt: string;
    envelopes: Array<{ participantId: string; encryptedEnvelope: string; nextVersion: number }>;
    audit: AuditEvent;
  }): Promise<void>;
  initiateDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    handoff: HandoffRecord;
    audit: AuditEvent;
  }): Promise<void>;
  blockDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    reason: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<void>;
  claimHandoff(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    predecessorId: string;
    predecessorEncPublicKey: string;
    predecessorEdgeVersion: number;
    claimSignature: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<void>;
  fulfillHandoff(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    predecessorId: string;
    expectedPredecessorEdgeVersion: number;
    newEncryptedEnvelope: string;
    fulfillSignature: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<number>;
  listHandoffs(groupId: string): Promise<HandoffRecord[]>;
  getHandoff(groupId: string, dropoutId: string): Promise<HandoffRecord | null>;
  listAuditEvents(groupId: string): Promise<AuditEvent[]>;
  saveWrappedVault(groupId: string, participantId: string, wrappedVault: WrappedVaultKey): Promise<void>;
  updateForbiddenRules(
    groupId: string,
    expectedVersion: number,
    forbiddenNamePairs: Array<{ giverName: string; recipientName: string }>,
    audit: AuditEvent
  ): Promise<void>;
  updateWishlist(
    groupId: string,
    participantId: string,
    expectedGroupVersion: number,
    wishlist: string,
    audit: AuditEvent
  ): Promise<void>;
}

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

export class DynamoRepository implements GroupRepository {
  private doc: DynamoDBDocumentClient;

  constructor(
    private groupsTable: string,
    private participantsTable: string,
    private handoffsTable: string,
    private auditTable: string
  ) {
    const endpoint = process.env.DYNAMODB_ENDPOINT?.trim();
    const client = new DynamoDBClient(
      endpoint
        ? {
            endpoint,
            region: process.env.AWS_REGION || 'ap-south-1',
            credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
          }
        : {}
    );
    this.doc = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async createGroup(group: GroupRecord, initialAudit: AuditEvent): Promise<void> {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.groupsTable,
                Item: group,
                ConditionExpression: 'attribute_not_exists(groupId)',
              },
            },
            {
              Put: {
                TableName: this.auditTable,
                Item: { groupId: group.groupId, ...initialAudit },
                ConditionExpression: 'attribute_not_exists(#seq)',
                ExpressionAttributeNames: { '#seq': 'sequence' },
              },
            },
          ],
        })
      );
    } catch (err) {
      wrapDynamoError(err);
    }
  }

  async getGroup(groupId: string): Promise<GroupRecord | null> {
    const res = await this.doc.send(new GetCommand({ TableName: this.groupsTable, Key: { groupId } }));
    return (res.Item as GroupRecord | undefined) ?? null;
  }

  async addParticipant(
    participant: ParticipantRecord,
    expectedGroupVersion: number,
    audit: AuditEvent
  ): Promise<void> {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.participantsTable,
                Item: participant,
                ConditionExpression: 'attribute_not_exists(participantId)',
              },
            },
            {
              Update: {
                TableName: this.groupsTable,
                Key: { groupId: participant.groupId },
                UpdateExpression:
                  'SET auditHeadHash = :ah, auditSequence = :asq, version = :nv',
                ConditionExpression: '#status = :open AND version = :ev',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':open': 'OPEN',
                  ':ev': expectedGroupVersion,
                  ':nv': expectedGroupVersion + 1,
                  ':ah': audit.eventHash,
                  ':asq': audit.sequence,
                },
              },
            },
            {
              Put: {
                TableName: this.auditTable,
                Item: { groupId: participant.groupId, ...audit },
                ConditionExpression: 'attribute_not_exists(#seq)',
                ExpressionAttributeNames: { '#seq': 'sequence' },
              },
            },
          ],
        })
      );
    } catch (err) {
      wrapDynamoError(err);
    }
  }

  async listParticipants(groupId: string): Promise<ParticipantRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.participantsTable,
        KeyConditionExpression: 'groupId = :gid',
        ExpressionAttributeValues: { ':gid': groupId },
      })
    );
    return (res.Items as ParticipantRecord[] | undefined) ?? [];
  }

  async getParticipant(groupId: string, participantId: string): Promise<ParticipantRecord | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.participantsTable, Key: { groupId, participantId } })
    );
    return (res.Item as ParticipantRecord | undefined) ?? null;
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
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression:
                'SET #status = :drawn, rosterHash = :rh, forbiddenHash = :fh, drawnAt = :da, auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: '#status = :open AND version = :ev',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':drawn': 'DRAWN',
                ':open': 'OPEN',
                ':rh': params.rosterHash,
                ':fh': params.forbiddenHash,
                ':da': params.drawnAt,
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedVersion,
                ':nv': params.expectedVersion + 1,
              },
            },
          },
          ...params.envelopes.map(({ participantId, encryptedEnvelope }) => ({
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId },
              UpdateExpression: 'SET encryptedEnvelope = :env, envelopeVersion = :one',
              ConditionExpression: 'attribute_exists(participantId)',
              ExpressionAttributeValues: { ':env': encryptedEnvelope, ':one': 1 },
            },
          })),
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );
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
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression:
                'SET #status = :drawn, rosterHash = :rh, forbiddenHash = :fh, drawnAt = :da, auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: '#status = :blocked AND version = :ev',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':drawn': 'DRAWN',
                ':blocked': 'REPAIR_BLOCKED',
                ':rh': params.rosterHash,
                ':fh': params.forbiddenHash,
                ':da': params.drawnAt,
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedVersion,
                ':nv': params.expectedVersion + 1,
              },
            },
          },
          ...params.envelopes.map(({ participantId, encryptedEnvelope, nextVersion }) => ({
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId },
              UpdateExpression: 'SET encryptedEnvelope = :env, envelopeVersion = :ver',
              ConditionExpression: 'attribute_exists(participantId)',
              ExpressionAttributeValues: { ':env': encryptedEnvelope, ':ver': nextVersion },
            },
          })),
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );
  }

  async initiateDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    handoff: HandoffRecord;
    audit: AuditEvent;
  }): Promise<void> {
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId: params.dropoutId },
              UpdateExpression: 'SET #status = :pending',
              ConditionExpression: '#status = :active',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: { ':pending': 'DROPOUT_PENDING', ':active': 'ACTIVE' },
            },
          },
          {
            Put: {
              TableName: this.handoffsTable,
              Item: params.handoff,
              ConditionExpression: 'attribute_not_exists(dropoutId)',
            },
          },
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression: 'SET auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: '#status = :drawn AND version = :ev',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':drawn': 'DRAWN',
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedGroupVersion,
                ':nv': params.expectedGroupVersion + 1,
              },
            },
          },
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );
  }

  async blockDropout(params: {
    groupId: string;
    expectedGroupVersion: number;
    dropoutId: string;
    reason: string;
    updatedAt: string;
    audit: AuditEvent;
  }): Promise<void> {
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.handoffsTable,
              Key: { groupId: params.groupId, dropoutId: params.dropoutId },
              UpdateExpression: 'SET #state = :blocked, reason = :r, updatedAt = :ua',
              ConditionExpression: 'attribute_exists(dropoutId)',
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: {
                ':blocked': 'BLOCKED',
                ':r': params.reason,
                ':ua': params.updatedAt,
              },
            },
          },
          {
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId: params.dropoutId },
              UpdateExpression: 'SET #status = :inactive REMOVE encryptedEnvelope',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: { ':inactive': 'INACTIVE' },
            },
          },
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression:
                'SET #status = :rb, auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: 'version = :ev',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':rb': 'REPAIR_BLOCKED',
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedGroupVersion,
                ':nv': params.expectedGroupVersion + 1,
              },
            },
          },
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );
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
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.handoffsTable,
              Key: { groupId: params.groupId, dropoutId: params.dropoutId },
              UpdateExpression:
                'SET #state = :claimed, predecessorId = :pid, predecessorEncPublicKey = :pek, predecessorEdgeVersion = :pev, claimSignature = :cs, updatedAt = :ua',
              ConditionExpression: '#state = :pending',
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: {
                ':claimed': 'CLAIMED',
                ':pending': 'PENDING_CLAIM',
                ':pid': params.predecessorId,
                ':pek': params.predecessorEncPublicKey,
                ':pev': params.predecessorEdgeVersion,
                ':cs': params.claimSignature,
                ':ua': params.updatedAt,
              },
            },
          },
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression: 'SET auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: 'version = :ev',
              ExpressionAttributeValues: {
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedGroupVersion,
                ':nv': params.expectedGroupVersion + 1,
              },
            },
          },
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );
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
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.handoffsTable,
              Key: { groupId: params.groupId, dropoutId: params.dropoutId },
              UpdateExpression:
                'SET #state = :accepted, fulfillSignature = :fs, updatedAt = :ua',
              ConditionExpression: '#state = :claimed AND predecessorId = :pid',
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: {
                ':accepted': 'ACCEPTED',
                ':claimed': 'CLAIMED',
                ':pid': params.predecessorId,
                ':fs': params.fulfillSignature,
                ':ua': params.updatedAt,
              },
            },
          },
          {
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId: params.dropoutId },
              UpdateExpression:
                'SET #status = :inactive, envelopeVersion = envelopeVersion + :one REMOVE encryptedEnvelope',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':inactive': 'INACTIVE',
                ':one': 1,
              },
            },
          },
          {
            Update: {
              TableName: this.participantsTable,
              Key: { groupId: params.groupId, participantId: params.predecessorId },
              UpdateExpression:
                'SET encryptedEnvelope = :env, envelopeVersion = envelopeVersion + :one',
              ConditionExpression:
                'attribute_exists(envelopeVersion) AND envelopeVersion = :expectedEdgeVer AND #status = :active',
              ExpressionAttributeNames: { '#status': 'status' },
              ExpressionAttributeValues: {
                ':env': params.newEncryptedEnvelope,
                ':one': 1,
                ':expectedEdgeVer': params.expectedPredecessorEdgeVersion,
                ':active': 'ACTIVE',
              },
            },
          },
          {
            Update: {
              TableName: this.groupsTable,
              Key: { groupId: params.groupId },
              UpdateExpression: 'SET auditHeadHash = :ah, auditSequence = :asq, version = :nv',
              ConditionExpression: 'version = :ev',
              ExpressionAttributeValues: {
                ':ah': params.audit.eventHash,
                ':asq': params.audit.sequence,
                ':ev': params.expectedGroupVersion,
                ':nv': params.expectedGroupVersion + 1,
              },
            },
          },
          {
            Put: {
              TableName: this.auditTable,
              Item: { groupId: params.groupId, ...params.audit },
              ConditionExpression: 'attribute_not_exists(#seq)',
              ExpressionAttributeNames: { '#seq': 'sequence' },
            },
          },
        ],
      })
    );

    const updated = await this.getParticipant(params.groupId, params.predecessorId);
    return updated?.envelopeVersion ?? params.expectedPredecessorEdgeVersion + 1;
  }

  async listHandoffs(groupId: string): Promise<HandoffRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.handoffsTable,
        KeyConditionExpression: 'groupId = :gid',
        ExpressionAttributeValues: { ':gid': groupId },
      })
    );
    return (res.Items as HandoffRecord[] | undefined) ?? [];
  }

  async getHandoff(groupId: string, dropoutId: string): Promise<HandoffRecord | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.handoffsTable, Key: { groupId, dropoutId } })
    );
    return (res.Item as HandoffRecord | undefined) ?? null;
  }

  async listAuditEvents(groupId: string): Promise<AuditEvent[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.auditTable,
        KeyConditionExpression: 'groupId = :gid',
        ExpressionAttributeValues: { ':gid': groupId },
        ScanIndexForward: true,
      })
    );
    return (res.Items as AuditEvent[] | undefined) ?? [];
  }

  async saveWrappedVault(
    groupId: string,
    participantId: string,
    wrappedVault: WrappedVaultKey
  ): Promise<void> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.participantsTable,
          Key: { groupId, participantId },
          UpdateExpression: 'SET wrappedVault = :wv',
          ConditionExpression: 'attribute_exists(participantId)',
          ExpressionAttributeValues: { ':wv': wrappedVault },
        })
      );
    } catch (err) {
      wrapDynamoError(err);
    }
  }

  async updateForbiddenRules(
    groupId: string,
    expectedVersion: number,
    forbiddenNamePairs: Array<{ giverName: string; recipientName: string }>,
    audit: AuditEvent
  ): Promise<void> {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.groupsTable,
                Key: { groupId },
                UpdateExpression: 'SET forbiddenNamePairs = :fnp, auditHeadHash = :ah, auditSequence = :asq, version = :nv',
                ConditionExpression: '#status = :open AND version = :ev',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':fnp': forbiddenNamePairs,
                  ':ah': audit.eventHash,
                  ':asq': audit.sequence,
                  ':nv': expectedVersion + 1,
                  ':open': 'OPEN',
                  ':ev': expectedVersion,
                },
              },
            },
            {
              Put: {
                TableName: this.auditTable,
                Item: { groupId, ...audit },
                ConditionExpression: 'attribute_not_exists(#seq)',
                ExpressionAttributeNames: { '#seq': 'sequence' },
              },
            },
          ],
        })
      );
    } catch (err) {
      wrapDynamoError(err);
    }
  }

  async updateWishlist(
    groupId: string,
    participantId: string,
    expectedGroupVersion: number,
    wishlist: string,
    audit: AuditEvent
  ): Promise<void> {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.participantsTable,
                Key: { groupId, participantId },
                UpdateExpression: 'SET wishlist = :wl',
                ConditionExpression: 'attribute_exists(participantId) AND #pstatus = :active',
                ExpressionAttributeNames: { '#pstatus': 'status' },
                ExpressionAttributeValues: { ':wl': wishlist, ':active': 'ACTIVE' },
              },
            },
            {
              Update: {
                TableName: this.groupsTable,
                Key: { groupId },
                UpdateExpression: 'SET auditHeadHash = :ah, auditSequence = :asq, version = :nv',
                ConditionExpression: '#status = :open AND version = :ev',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':ah': audit.eventHash,
                  ':asq': audit.sequence,
                  ':nv': expectedGroupVersion + 1,
                  ':open': 'OPEN',
                  ':ev': expectedGroupVersion,
                },
              },
            },
            {
              Put: {
                TableName: this.auditTable,
                Item: { groupId, ...audit },
                ConditionExpression: 'attribute_not_exists(#seq)',
                ExpressionAttributeNames: { '#seq': 'sequence' },
              },
            },
          ],
        })
      );
    } catch (err) {
      wrapDynamoError(err);
    }
  }
}
