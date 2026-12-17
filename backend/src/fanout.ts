import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBBatchResponse, DynamoDBStreamEvent } from 'aws-lambda';

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const CONNECTIONS_TABLE = process.env.CONNECTIONS_TABLE ?? 'Connections';

function getWsClient(): ApiGatewayManagementApiClient | null {
  const endpoint = process.env.WS_MANAGEMENT_ENDPOINT;
  if (!endpoint) return null;
  return new ApiGatewayManagementApiClient({ endpoint });
}

export async function handler(event: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> {
  const ws = getWsClient();
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];

  for (const record of event.Records) {
    if (record.eventName !== 'INSERT' && record.eventName !== 'MODIFY') continue;
    const groupId = record.dynamodb?.NewImage?.groupId?.S;
    const eventType = record.dynamodb?.NewImage?.eventType?.S ?? 'STATE_CHANGED';
    if (!groupId || !ws) continue;

    try {
      const conns = await doc.send(
        new QueryCommand({
          TableName: CONNECTIONS_TABLE,
          KeyConditionExpression: 'groupId = :gid',
          ExpressionAttributeValues: { ':gid': groupId },
        })
      );

      const payload = new TextEncoder().encode(
        JSON.stringify({
          type: eventType,
          groupId,
          eventId: record.eventID,
        })
      );

      await Promise.all(
        (conns.Items ?? []).map(async (item) => {
          const connectionId = item.connectionId as string;
          try {
            await ws.send(
              new PostToConnectionCommand({
                ConnectionId: connectionId,
                Data: payload,
              })
            );
          } catch (err: unknown) {
            const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata
              ?.httpStatusCode;
            if (status === 410) {
              await doc.send(
                new DeleteCommand({
                  TableName: CONNECTIONS_TABLE,
                  Key: { groupId, connectionId },
                })
              );
              return;
            }
            throw err;
          }
        })
      );
    } catch {
      if (record.eventID) {
        batchItemFailures.push({ itemIdentifier: record.eventID });
      }
    }
  }

  return { batchItemFailures };
}
