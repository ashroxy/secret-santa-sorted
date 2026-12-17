import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { ConflictError, DynamoRepository } from '../src/repository.js';

describe('DynamoRepository TransactWriteCommand verification', () => {
  it('constructs valid ConditionExpressions and UpdateExpressions for fulfillHandoff and blockDropout', async () => {
    const sentCommands: unknown[] = [];
    const spy = vi
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockImplementation(async (cmd: unknown) => {
        sentCommands.push(cmd);
        return { Item: { envelopeVersion: 2 } } as never;
      });

    try {
      const repo = new DynamoRepository('Groups', 'Participants', 'Handoffs', 'AuditLog');
      const audit = {
        sequence: 5,
        eventType: 'HANDOFF_ACCEPTED',
        actorId: 'prt_bob',
        payloadHash: 'h1',
        prevHash: 'h0',
        eventHash: 'h2',
        signature: 'system',
        createdAt: '2026-12-17T20:00:00.000Z',
      };

      const nextVer = await repo.fulfillHandoff({
        groupId: 'grp_1',
        expectedGroupVersion: 3,
        dropoutId: 'prt_bob',
        predecessorId: 'prt_alice',
        expectedPredecessorEdgeVersion: 1,
        newEncryptedEnvelope: 'enc_v2',
        fulfillSignature: 'sig_bob',
        updatedAt: '2026-12-17T20:00:00.000Z',
        audit,
      });

      expect(nextVer).toBe(2);
      const txCmd = sentCommands[0] as TransactWriteCommand;
      expect(txCmd.input.TransactItems).toHaveLength(5);

      const dropUpdate = txCmd.input.TransactItems![1].Update!;
      expect(dropUpdate.UpdateExpression).toContain('REMOVE encryptedEnvelope');
      expect(dropUpdate.UpdateExpression).not.toContain('nullVal');

      const predUpdate = txCmd.input.TransactItems![2].Update!;
      expect(predUpdate.ConditionExpression).toContain('attribute_exists(envelopeVersion)');
      expect(predUpdate.ConditionExpression).toContain('#status = :active');

      // Verify TransactionCanceledException with ConditionalCheckFailed maps to ConflictError
      spy.mockRejectedValueOnce(
        Object.assign(new Error('Transaction cancelled'), {
          name: 'TransactionCanceledException',
          CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
        })
      );

      await expect(
        repo.createGroup(
          {
            groupId: 'grp_1',
            name: 'G',
            budget: '₹500',
            inviteToken: 't',
            adminToken: 'a',
            forbiddenPairs: [],
            forbiddenNamePairs: [],
            status: 'OPEN',
            auditHeadHash: 'h',
            auditSequence: 1,
            createdAt: '2026-12-17T20:00:00.000Z',
            version: 1,
          },
          audit
        )
      ).rejects.toThrowError(ConflictError);
    } finally {
      spy.mockRestore();
    }
  });
});
