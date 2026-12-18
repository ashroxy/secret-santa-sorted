import cors from 'cors';
import express from 'express';
import { SecretSantaService } from './handlers.js';
import { DynamoRepository, MemoryRepository } from './repository.js';

const useDynamo = Boolean(process.env.GROUPS_TABLE && process.env.PARTICIPANTS_TABLE);
const repo = useDynamo
  ? new DynamoRepository(
      process.env.GROUPS_TABLE!,
      process.env.PARTICIPANTS_TABLE!,
      process.env.HANDOFFS_TABLE ?? 'Handoffs',
      process.env.AUDIT_TABLE ?? 'AuditLog'
    )
  : new MemoryRepository();

const service = new SecretSantaService(repo);
const app = express();

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '64kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, storage: useDynamo ? 'dynamodb' : 'memory' });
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

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => {
  console.log(
    `Secret Santa API listening on http://localhost:${port} (${useDynamo ? 'DynamoDB' : 'Memory'})`
  );
});
