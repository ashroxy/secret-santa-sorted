import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { SecretSantaService } from './handlers.js';
import { DynamoRepository } from './repository.js';
import { SlidingWindowRateLimiter } from './rateLimit.js';

const repo = new DynamoRepository(
  process.env.GROUPS_TABLE ?? 'Groups',
  process.env.PARTICIPANTS_TABLE ?? 'Participants',
  process.env.HANDOFFS_TABLE ?? 'Handoffs',
  process.env.AUDIT_TABLE ?? 'AuditLog'
);
const service = new SecretSantaService(repo);
const mutationLimiter = new SlidingWindowRateLimiter(30, 60_000);

function json(
  statusCode: number,
  body: unknown,
  requestId: string,
  extraHeaders?: Record<string, string>
): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'x-request-id': requestId,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

function sanitizeRequestId(raw: string | undefined, fallback?: string): string {
  if (raw && SAFE_REQUEST_ID_RE.test(raw)) return raw;
  if (fallback && SAFE_REQUEST_ID_RE.test(fallback)) return fallback;
  return randomUUID();
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const method = event.requestContext.http.method;
  const path = event.rawPath;
  const requestId = sanitizeRequestId(
    event.headers?.['x-request-id'],
    event.requestContext.requestId
  );
  const sourceIp = event.requestContext.http.sourceIp ?? 'unknown';

  if (method === 'POST' || method === 'PATCH') {
    const decision = mutationLimiter.check(`${sourceIp}:${path}`);
    if (!decision.allowed) {
      return json(
        429,
        { error: 'Too many requests. Please slow down and try again.' },
        requestId,
        { 'retry-after': String(decision.retryAfterSec) }
      );
    }
  }

  let body: Record<string, unknown> = {};
  if (event.body) {
    try {
      body = JSON.parse(event.body);
    } catch {
      return json(400, { error: 'Invalid JSON request body.' }, requestId);
    }
  }

  try {
    if (method === 'POST' && path === '/groups') {
      const res = await service.createGroup(body);
      return json(res.status, res.body, requestId);
    }

    const groupMatch = path.match(/^\/groups\/([^/]+)$/);
    if (method === 'GET' && groupMatch) {
      const res = await service.getGroup(groupMatch[1]);
      return json(res.status, res.body, requestId);
    }

    const joinMatch = path.match(/^\/groups\/([^/]+)\/join$/);
    if (method === 'POST' && joinMatch) {
      const res = await service.joinGroup(joinMatch[1], body);
      return json(res.status, res.body, requestId);
    }

    const drawMatch = path.match(/^\/groups\/([^/]+)\/draw$/);
    if (method === 'POST' && drawMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.drawGroup(drawMatch[1], { ...body, adminToken });
      return json(res.status, res.body, requestId);
    }

    const redrawMatch = path.match(/^\/groups\/([^/]+)\/redraw$/);
    if (method === 'POST' && redrawMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.redrawGroup(redrawMatch[1], { adminToken });
      return json(res.status, res.body, requestId);
    }

    const initDropMatch = path.match(/^\/groups\/([^/]+)\/dropout\/initiate$/);
    if (method === 'POST' && initDropMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.initiateDropout(initDropMatch[1], { ...body, adminToken });
      return json(res.status, res.body, requestId);
    }

    const blockDropMatch = path.match(/^\/groups\/([^/]+)\/dropout\/block$/);
    if (method === 'POST' && blockDropMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.blockDropout(blockDropMatch[1], { ...body, adminToken });
      return json(res.status, res.body, requestId);
    }

    const claimMatch = path.match(/^\/groups\/([^/]+)\/handoff\/claim$/);
    if (method === 'POST' && claimMatch) {
      const res = await service.claimHandoff(claimMatch[1], body);
      return json(res.status, res.body, requestId);
    }

    const fulfillMatch = path.match(/^\/groups\/([^/]+)\/handoff\/fulfill$/);
    if (method === 'POST' && fulfillMatch) {
      const res = await service.fulfillHandoff(fulfillMatch[1], body);
      return json(res.status, res.body, requestId);
    }

    const envelopeMatch = path.match(/^\/groups\/([^/]+)\/envelope\/([^/]+)$/);
    if (method === 'GET' && envelopeMatch) {
      const res = await service.getEnvelope(envelopeMatch[1], envelopeMatch[2]);
      return json(res.status, res.body, requestId);
    }

    const auditMatch = path.match(/^\/groups\/([^/]+)\/audit$/);
    if (method === 'GET' && auditMatch) {
      const res = await service.getAuditLog(auditMatch[1]);
      return json(res.status, res.body, requestId);
    }

    const vaultPostMatch = path.match(/^\/groups\/([^/]+)\/vault$/);
    if (method === 'POST' && vaultPostMatch) {
      const res = await service.saveVault(vaultPostMatch[1], body);
      return json(res.status, res.body, requestId);
    }

    const vaultGetMatch = path.match(/^\/groups\/([^/]+)\/vault\/([^/]+)$/);
    if (method === 'GET' && vaultGetMatch) {
      const res = await service.getVault(vaultGetMatch[1], vaultGetMatch[2]);
      return json(res.status, res.body, requestId);
    }

    const rulesPatchMatch = path.match(/^\/groups\/([^/]+)\/rules$/);
    if (method === 'PATCH' && rulesPatchMatch) {
      const adminToken = event.headers?.['x-admin-token'] ?? (body.adminToken as string | undefined);
      const res = await service.updateRules(rulesPatchMatch[1], { ...body, adminToken });
      return json(res.status, res.body, requestId);
    }

    const wishlistPatchMatch = path.match(/^\/groups\/([^/]+)\/participants\/([^/]+)\/wishlist$/);
    if (method === 'PATCH' && wishlistPatchMatch) {
      const res = await service.updateWishlist(wishlistPatchMatch[1], wishlistPatchMatch[2], body);
      return json(res.status, res.body, requestId);
    }

    return json(404, { error: 'Route not found.' }, requestId);
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', requestId, method, path, error: String(err) }));
    return json(500, { error: 'Internal server error.' }, requestId);
  }
}
