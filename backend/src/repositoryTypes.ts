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
