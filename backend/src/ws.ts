import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const CONNECTIONS_TABLE = process.env.CONNECTIONS_TABLE ?? 'Connections';

export async function handler(
  event: APIGatewayProxyWebsocketEventV2
): Promise<APIGatewayProxyResultV2> {
  const { routeKey, connectionId } = event.requestContext;
  const query = (event as unknown as { queryStringParameters?: Record<string, string> })
    .queryStringParameters;

  if (routeKey === '$connect') {
    const groupId = query?.groupId?.trim();
    if (!groupId) {
      return { statusCode: 400, body: 'groupId query parameter is required.' };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    await doc.send(
      new PutCommand({
        TableName: CONNECTIONS_TABLE,
        Item: {
          groupId,
          connectionId,
          connectedAt: new Date().toISOString(),
          expiresAt: nowSec + 7200,
        },
      })
    );
    return { statusCode: 200, body: 'Connected' };
  }

  if (routeKey === '$disconnect') {
    const groupId = query?.groupId?.trim();
    if (groupId) {
      await doc.send(
        new DeleteCommand({
          TableName: CONNECTIONS_TABLE,
          Key: { groupId, connectionId },
        })
      );
    }
    return { statusCode: 200, body: 'Disconnected' };
  }

  return { statusCode: 200, body: 'OK' };
}
