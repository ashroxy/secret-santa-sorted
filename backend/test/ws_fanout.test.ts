import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyWebsocketEventV2, DynamoDBStreamEvent } from 'aws-lambda';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('WebSocket & DynamoDB Streams Fanout Handlers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.WS_MANAGEMENT_ENDPOINT;
  });

  it('validates groupId on $connect and stores/removes connections in DynamoDB', async () => {
    const sent: unknown[] = [];
    vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(async (cmd: unknown) => {
      sent.push(cmd);
      return {} as never;
    });

    const { handler: wsHandler } = await import('../src/ws.js');

    const badConnect = await wsHandler({
      requestContext: { routeKey: '$connect', connectionId: 'conn_1' },
    } as unknown as APIGatewayProxyWebsocketEventV2);
    expect(badConnect).toMatchObject({ statusCode: 400 });
    expect(sent).toHaveLength(0);

    const goodConnect = await wsHandler({
      requestContext: { routeKey: '$connect', connectionId: 'conn_1' },
      queryStringParameters: { groupId: 'grp_123' },
    } as unknown as APIGatewayProxyWebsocketEventV2);
    expect(goodConnect).toMatchObject({ statusCode: 200 });
    expect(sent[0]).toBeInstanceOf(PutCommand);
    expect((sent[0] as PutCommand).input.Item).toMatchObject({
      groupId: 'grp_123',
      connectionId: 'conn_1',
    });

    const disconnect = await wsHandler({
      requestContext: { routeKey: '$disconnect', connectionId: 'conn_1' },
      queryStringParameters: { groupId: 'grp_123' },
    } as unknown as APIGatewayProxyWebsocketEventV2);
    expect(disconnect).toMatchObject({ statusCode: 200 });
    expect(sent[1]).toBeInstanceOf(DeleteCommand);
  });

  it('fans out stream updates, prunes 410 Gone connections, and reports batchItemFailures on errors', async () => {
    process.env.WS_MANAGEMENT_ENDPOINT = 'https://ws.example.com/prod';
    const docSent: unknown[] = [];
    const wsSent: unknown[] = [];

    vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(async (cmd: unknown) => {
      docSent.push(cmd);
      if (cmd instanceof QueryCommand) {
        const gid = cmd.input.ExpressionAttributeValues?.[':gid'];
        if (gid === 'grp_fail') {
          throw new Error('DDB transient error');
        }
        return {
          Items: [
            { groupId: gid, connectionId: 'conn_live' },
            { groupId: gid, connectionId: 'conn_stale' },
          ],
        } as never;
      }
      return {} as never;
    });

    vi.spyOn(ApiGatewayManagementApiClient.prototype, 'send').mockImplementation(
      async (cmd: unknown) => {
        wsSent.push(cmd);
        if (cmd instanceof PostToConnectionCommand && cmd.input.ConnectionId === 'conn_stale') {
          const err = new Error('Gone') as Error & { $metadata?: { httpStatusCode: number } };
          err.$metadata = { httpStatusCode: 410 };
          throw err;
        }
        return {} as never;
      }
    );

    const { handler: fanoutHandler } = await import('../src/fanout.js');

    const streamEvent: DynamoDBStreamEvent = {
      Records: [
        {
          eventID: 'ev_1',
          eventName: 'INSERT',
          dynamodb: {
            NewImage: {
              groupId: { S: 'grp_ok' },
              eventType: { S: 'DRAW_COMPLETED' },
            },
          },
        },
        {
          eventID: 'ev_2',
          eventName: 'MODIFY',
          dynamodb: {
            NewImage: {
              groupId: { S: 'grp_fail' },
              eventType: { S: 'HANDOFF_ACCEPTED' },
            },
          },
        },
      ],
    };

    const result = await fanoutHandler(streamEvent);
    expect(wsSent).toHaveLength(2);
    expect(docSent.some((c) => c instanceof DeleteCommand)).toBe(true);
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'ev_2' }]);
  });
});
