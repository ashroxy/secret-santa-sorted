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
import {
  ConflictError,
  NotFoundError,
  wrapDynamoError,
  type ForbiddenNamePair,
  type GroupRecord,
  type GroupRepository,
  type HandoffRecord,
  type ParticipantRecord,
} from './repositoryTypes.js';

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
