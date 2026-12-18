import {
  CreateTableCommand,
  DynamoDBClient,
  ListTablesCommand,
  type CreateTableCommandInput,
} from '@aws-sdk/client-dynamodb';

const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const region = process.env.AWS_REGION || 'ap-south-1';

const client = new DynamoDBClient({
  endpoint,
  region,
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});

const TABLES: CreateTableCommandInput[] = [
  {
    TableName: process.env.GROUPS_TABLE || 'Groups',
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'groupId', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'groupId', KeyType: 'HASH' }],
  },
  {
    TableName: process.env.PARTICIPANTS_TABLE || 'Participants',
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [
      { AttributeName: 'groupId', AttributeType: 'S' },
      { AttributeName: 'participantId', AttributeType: 'S' },
    ],
    KeySchema: [
      { AttributeName: 'groupId', KeyType: 'HASH' },
      { AttributeName: 'participantId', KeyType: 'RANGE' },
    ],
  },
  {
    TableName: process.env.HANDOFFS_TABLE || 'Handoffs',
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [
      { AttributeName: 'groupId', AttributeType: 'S' },
      { AttributeName: 'dropoutId', AttributeType: 'S' },
    ],
    KeySchema: [
      { AttributeName: 'groupId', KeyType: 'HASH' },
      { AttributeName: 'dropoutId', KeyType: 'RANGE' },
    ],
  },
  {
    TableName: process.env.AUDIT_TABLE || 'AuditLog',
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [
      { AttributeName: 'groupId', AttributeType: 'S' },
      { AttributeName: 'sequence', AttributeType: 'N' },
    ],
    KeySchema: [
      { AttributeName: 'groupId', KeyType: 'HASH' },
      { AttributeName: 'sequence', KeyType: 'RANGE' },
    ],
  },
];

async function main() {
  const existing = new Set((await client.send(new ListTablesCommand({}))).TableNames ?? []);
  for (const def of TABLES) {
    if (existing.has(def.TableName!)) {
      console.log(`Table ${def.TableName} already exists.`);
      continue;
    }
    await client.send(new CreateTableCommand(def));
    console.log(`Created local DynamoDB table: ${def.TableName}`);
  }
}

main().catch((err) => {
  console.error('Failed to initialize local DynamoDB tables:', err);
  process.exit(1);
});
