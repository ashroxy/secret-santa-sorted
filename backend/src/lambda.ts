import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { SecretSantaService } from './handlers.js';
import { DynamoRepository } from './repository.js';

const repo = new DynamoRepository(
  process.env.GROUPS_TABLE ?? 'Groups',
  process.env.PARTICIPANTS_TABLE ?? 'Participants',
  process.env.HANDOFFS_TABLE ?? 'Handoffs',
  process.env.AUDIT_TABLE ?? 'AuditLog'
);
const service = new SecretSantaService(repo);

function json(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const method = event.requestContext.http.method;
  const path = event.rawPath;
  let body: Record<string, unknown> = {};
  if (event.body) {
    try {
      body = JSON.parse(event.body);
    } catch {
      return json(400, { error: 'Invalid JSON request body.' });
    }
  }

  try {
    if (method === 'POST' && path === '/groups') {
      const res = await service.createGroup(body);
      return json(res.status, res.body);
    }

    const groupMatch = path.match(/^\/groups\/([^/]+)$/);
    if (method === 'GET' && groupMatch) {
      const res = await service.getGroup(groupMatch[1]);
      return json(res.status, res.body);
    }

    const joinMatch = path.match(/^\/groups\/([^/]+)\/join$/);
    if (method === 'POST' && joinMatch) {
      const res = await service.joinGroup(joinMatch[1], body);
      return json(res.status, res.body);
    }

    const drawMatch = path.match(/^\/groups\/([^/]+)\/draw$/);
    if (method === 'POST' && drawMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.drawGroup(drawMatch[1], { ...body, adminToken });
      return json(res.status, res.body);
    }

    const redrawMatch = path.match(/^\/groups\/([^/]+)\/redraw$/);
    if (method === 'POST' && redrawMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.redrawGroup(redrawMatch[1], { adminToken });
      return json(res.status, res.body);
    }

    const initDropMatch = path.match(/^\/groups\/([^/]+)\/dropout\/initiate$/);
    if (method === 'POST' && initDropMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.initiateDropout(initDropMatch[1], { ...body, adminToken });
      return json(res.status, res.body);
    }

    const blockDropMatch = path.match(/^\/groups\/([^/]+)\/dropout\/block$/);
    if (method === 'POST' && blockDropMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.blockDropout(blockDropMatch[1], { ...body, adminToken });
      return json(res.status, res.body);
    }

    const claimMatch = path.match(/^\/groups\/([^/]+)\/handoff\/claim$/);
    if (method === 'POST' && claimMatch) {
      const res = await service.claimHandoff(claimMatch[1], body);
      return json(res.status, res.body);
    }

    const fulfillMatch = path.match(/^\/groups\/([^/]+)\/handoff\/fulfill$/);
    if (method === 'POST' && fulfillMatch) {
      const res = await service.fulfillHandoff(fulfillMatch[1], body);
      return json(res.status, res.body);
    }

    const envelopeMatch = path.match(/^\/groups\/([^/]+)\/envelope\/([^/]+)$/);
    if (method === 'GET' && envelopeMatch) {
      const res = await service.getEnvelope(envelopeMatch[1], envelopeMatch[2]);
      return json(res.status, res.body);
    }

    const auditMatch = path.match(/^\/groups\/([^/]+)\/audit$/);
    if (method === 'GET' && auditMatch) {
      const res = await service.getAuditLog(auditMatch[1]);
      return json(res.status, res.body);
    }

    const vaultPostMatch = path.match(/^\/groups\/([^/]+)\/vault$/);
    if (method === 'POST' && vaultPostMatch) {
      const res = await service.saveVault(vaultPostMatch[1], body);
      return json(res.status, res.body);
    }

    const vaultGetMatch = path.match(/^\/groups\/([^/]+)\/vault\/([^/]+)$/);
    if (method === 'GET' && vaultGetMatch) {
      const res = await service.getVault(vaultGetMatch[1], vaultGetMatch[2]);
      return json(res.status, res.body);
    }

    const rulesPatchMatch = path.match(/^\/groups\/([^/]+)\/rules$/);
    if (method === 'PATCH' && rulesPatchMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.updateRules(rulesPatchMatch[1], { ...body, adminToken });
      return json(res.status, res.body);
    }

    const wishlistPatchMatch = path.match(/^\/groups\/([^/]+)\/participants\/([^/]+)\/wishlist$/);
    if (method === 'PATCH' && wishlistPatchMatch) {
      const res = await service.updateWishlist(wishlistPatchMatch[1], wishlistPatchMatch[2], body);
      return json(res.status, res.body);
    }

    return json(404, { error: 'Route not found.' });
  } catch (err) {
    console.error('Unhandled Lambda error:', err);
    return json(500, { error: 'Internal server error.' });
  }
}
