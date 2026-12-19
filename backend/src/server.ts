import { createServer, type Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import cors from 'cors';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { SecretSantaService } from './handlers.js';
import { DynamoRepository, MemoryRepository, type GroupRepository } from './repository.js';
import { SlidingWindowRateLimiter } from './rateLimit.js';

export function buildRepoFromEnv(): { repo: GroupRepository; useDynamo: boolean } {
  const useDynamo = Boolean(process.env.GROUPS_TABLE && process.env.PARTICIPANTS_TABLE);
  const repo = useDynamo
    ? new DynamoRepository(
        process.env.GROUPS_TABLE!,
        process.env.PARTICIPANTS_TABLE!,
        process.env.HANDOFFS_TABLE ?? 'Handoffs',
        process.env.AUDIT_TABLE ?? 'AuditLog'
      )
    : new MemoryRepository();
  return { repo, useDynamo };
}

export function createServerApp(repo: GroupRepository, useDynamo = false): {
  app: express.Express;
  httpServer: HttpServer;
  wss: WebSocketServer;
  broadcastGroupUpdate: (groupId: string, type?: string) => void;
} {
  const service = new SecretSantaService(repo);
  const mutationLimiter = new SlidingWindowRateLimiter(30, 60_000);
  const app = express();
  const httpServer = createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const rooms = new Map<string, Set<WebSocket>>();

  wss.on('connection', (socket, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    const groupId = url.searchParams.get('groupId')?.trim();
    if (!groupId) {
      socket.close(1008, 'groupId query parameter is required.');
      return;
    }
    let set = rooms.get(groupId);
    if (!set) {
      set = new Set();
      rooms.set(groupId, set);
    }
    set.add(socket);
    socket.on('close', () => {
      set?.delete(socket);
      if (set && set.size === 0) rooms.delete(groupId);
    });
  });

  const broadcastGroupUpdate = (groupId: string, type = 'STATE_CHANGED') => {
    const set = rooms.get(groupId);
    if (!set || set.size === 0) return;
    const payload = JSON.stringify({ type, groupId });
    for (const client of set) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '64kb' }));
  const safeRequestIdRe = /^[A-Za-z0-9._-]{1,64}$/;
  app.use((req, res, next) => {
    const rawId = req.headers['x-request-id'];
    const reqId = typeof rawId === 'string' && safeRequestIdRe.test(rawId) ? rawId : randomUUID();
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' || req.method === 'PATCH') {
      const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
      const decision = mutationLimiter.check(`${ip}:${req.path}`);
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSec));
        res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
        return;
      }
    }
    next();
  });

  app.use('/groups/:id', (req, res, next) => {
    if (req.method === 'POST' || req.method === 'PATCH') {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          broadcastGroupUpdate(req.params.id);
        }
      });
    }
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, storage: useDynamo ? 'dynamodb' : 'memory', websocket: true });
  });

  app.post('/groups', async (req, res, next) => {
    try {
      const result = await service.createGroup(req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.get('/groups/:id', async (req, res, next) => {
    try {
      const result = await service.getGroup(req.params.id);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/join', async (req, res, next) => {
    try {
      const result = await service.joinGroup(req.params.id, req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/draw', async (req, res, next) => {
    try {
      const adminToken = req.header('x-admin-token') ?? req.body?.adminToken;
      const result = await service.drawGroup(req.params.id, { ...req.body, adminToken });
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/redraw', async (req, res, next) => {
    try {
      const adminToken = req.header('x-admin-token') ?? req.body?.adminToken;
      const result = await service.redrawGroup(req.params.id, { adminToken });
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/dropout/initiate', async (req, res, next) => {
    try {
      const adminToken = req.header('x-admin-token') ?? req.body?.adminToken;
      const result = await service.initiateDropout(req.params.id, { ...req.body, adminToken });
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/dropout/block', async (req, res, next) => {
    try {
      const adminToken = req.header('x-admin-token') ?? req.body?.adminToken;
      const result = await service.blockDropout(req.params.id, { ...req.body, adminToken });
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/handoff/claim', async (req, res, next) => {
    try {
      const result = await service.claimHandoff(req.params.id, req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/handoff/fulfill', async (req, res, next) => {
    try {
      const result = await service.fulfillHandoff(req.params.id, req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.get('/groups/:id/envelope/:participantId', async (req, res, next) => {
    try {
      const result = await service.getEnvelope(req.params.id, req.params.participantId);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.get('/groups/:id/audit', async (req, res, next) => {
    try {
      const result = await service.getAuditLog(req.params.id);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/groups/:id/vault', async (req, res, next) => {
    try {
      const result = await service.saveVault(req.params.id, req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.get('/groups/:id/vault/:participantId', async (req, res, next) => {
    try {
      const result = await service.getVault(req.params.id, req.params.participantId);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/groups/:id/rules', async (req, res, next) => {
    try {
      const adminToken = req.header('x-admin-token') ?? req.body?.adminToken;
      const result = await service.updateRules(req.params.id, { ...req.body, adminToken });
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/groups/:id/participants/:participantId/wishlist', async (req, res, next) => {
    try {
      const result = await service.updateWishlist(req.params.id, req.params.participantId, req.body);
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number })?.status;
    if (status === 413) {
      res.status(413).json({ error: 'Request payload too large (max 64kb).' });
      return;
    }
    if (err instanceof SyntaxError && status === 400) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return { app, httpServer, wss, broadcastGroupUpdate };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const { repo, useDynamo } = buildRepoFromEnv();
  const { httpServer } = createServerApp(repo, useDynamo);
  const port = Number(process.env.PORT ?? 3001);
  httpServer.listen(port, () => {
    console.log(
      `Secret Santa API listening on http://localhost:${port} (${useDynamo ? 'DynamoDB' : 'Memory'})`
    );
  });
}
