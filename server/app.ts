import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { loadConfig, type ServerConfig } from './config.js';
import { AccessDatabase, timingSafeCompareSecret, type SessionIdentity } from './db.js';

interface AuthenticatedRequest extends Request {
  identity?: SessionIdentity;
}

interface TrackedSocket {
  ws: WebSocket;
  identity: SessionIdentity;
  isAlive: boolean;
}

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return '';
  return header.slice('Bearer '.length).trim();
}

function validateUsername(username: unknown): string | null {
  if (typeof username !== 'string') return null;
  const trimmed = username.trim();
  if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(trimmed)) return null;
  return trimmed;
}

function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string') return null;
  if (password.length < 4 || password.length > 128) return null;
  return password;
}

export interface AppInstance {
  app: express.Express;
  server: http.Server;
  db: AccessDatabase;
  config: ServerConfig;
  close: () => Promise<void>;
}

export function createApp(overrides: Partial<ServerConfig> = {}): AppInstance {
  const config = loadConfig(overrides);
  const db = new AccessDatabase(config.dbPath, config.sessionTtlMs);
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const clients = new Set<TrackedSocket>();

  function sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcastToBoss(): void {
    const users = db.listUsers();
    for (const client of clients) {
      if (client.identity.role === 'boss') {
        sendJson(client.ws, { type: 'USERS_SYNC', users });
      }
    }
  }

  function pushStatusToUser(uniqueId: string, status: 'approved' | 'denied'): void {
    for (const client of clients) {
      if (client.identity.role === 'user' && client.identity.uniqueId === uniqueId) {
        client.identity.status = status;
        sendJson(client.ws, {
          type: 'ACCESS_STATUS',
          status,
          uniqueId,
          username: client.identity.username,
        });
      }
    }
  }

  function disconnectAllUsersOnRevoke(): void {
    for (const client of Array.from(clients)) {
      if (client.identity.role === 'user') {
        sendJson(client.ws, {
          type: 'REVOKE_ALL',
          message: 'All active user sessions were revoked by Boss. Please log in to request access again.',
        });
        client.ws.close(4001, 'Revoked by Boss');
        clients.delete(client);
      }
    }
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const token = url.searchParams.get('token') || '';
    const identity = db.getSession(token);

    if (!identity) {
      sendJson(ws, { type: 'UNAUTHORIZED', reason: 'Session expired or revoked.' });
      ws.close(4001, 'Unauthorized');
      return;
    }

    const tracked: TrackedSocket = { ws, identity, isAlive: true };
    clients.add(tracked);

    ws.on('pong', () => {
      tracked.isAlive = true;
    });

    ws.on('close', () => {
      clients.delete(tracked);
      if (identity.role === 'user') {
        broadcastToBoss();
      }
    });

    if (identity.role === 'boss') {
      sendJson(ws, { type: 'USERS_SYNC', users: db.listUsers() });
    } else {
      sendJson(ws, {
        type: 'ACCESS_STATUS',
        status: identity.status,
        uniqueId: identity.uniqueId,
        username: identity.username,
        requestCount: identity.requestCount,
      });
      broadcastToBoss();
    }
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of Array.from(clients)) {
      if (!client.isAlive) {
        client.ws.terminate();
        clients.delete(client);
        continue;
      }
      client.isAlive = false;
      client.ws.ping();
    }
  }, 25_000);

  app.use(express.json({ limit: '64kb' }));

  // Enable cross-origin isolation for Stockfish WASM SharedArrayBuffer support when available,
  // while remaining compatible with same-origin assets and live webcam getUserMedia().
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    next();
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    const token = extractBearerToken(req);
    const identity = db.getSession(token);
    if (!identity) {
      res.status(401).json({ error: 'Session expired, invalid, or revoked.' });
      return;
    }
    req.identity = identity;
    next();
  }

  function requireBoss(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    requireAuth(req, res, () => {
      if (req.identity?.role !== 'boss') {
        res.status(403).json({ error: 'Boss authorization required.' });
        return;
      }
      next();
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/auth/boss', (req, res) => {
    const password = validatePassword(req.body?.password);
    if (!password) {
      res.status(400).json({ error: 'Boss password is required (4–128 chars).' });
      return;
    }

    if (!timingSafeCompareSecret(password, config.bossPassword)) {
      res.status(401).json({ error: 'Invalid Boss password.' });
      return;
    }

    const identity = db.createBossSession();
    res.json(identity);
  });

  app.post('/api/auth/user', (req, res) => {
    if (req.body?.email !== undefined) {
      res.status(400).json({ error: 'Email login is disabled. Use username and password only.' });
      return;
    }
    const username = validateUsername(req.body?.username);
    if (!username) {
      res.status(400).json({
        error: 'Username must be 2–32 characters (letters, numbers, _, ., or -).',
      });
      return;
    }
    const password = validatePassword(req.body?.password);
    if (!password) {
      res.status(400).json({ error: 'Password must be 4–128 characters.' });
      return;
    }

    const result = db.authenticateOrRequestUser(username, password);
    if (result.error || !result.identity) {
      res.status(401).json({ error: result.error || 'Authentication failed.' });
      return;
    }

    broadcastToBoss();
    res.json(result.identity);
  });

  app.post('/api/auth/resubmit', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.identity?.role !== 'user') {
      res.status(403).json({ error: 'User session required.' });
      return;
    }
    const updated = db.resubmitAccessRequest(req.identity.token);
    if (!updated) {
      res.status(401).json({ error: 'Session invalid or revoked.' });
      return;
    }
    broadcastToBoss();
    res.json(updated);
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(req.identity);
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      db.deleteSession(token);
      for (const client of Array.from(clients)) {
        if (client.identity.token === token) {
          client.ws.close(1000, 'Logged out');
          clients.delete(client);
        }
      }
      broadcastToBoss();
    }
    res.json({ ok: true });
  });

  app.get('/api/boss/users', requireBoss, (_req, res) => {
    res.json({ users: db.listUsers() });
  });

  app.post('/api/boss/users/:uniqueId/approve', requireBoss, (req, res) => {
    const uniqueId = String(req.params.uniqueId || '').trim();
    const user = db.setUserStatusByUniqueId(uniqueId, 'approved');
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    pushStatusToUser(uniqueId, 'approved');
    broadcastToBoss();
    res.json({ user });
  });

  app.post('/api/boss/users/:uniqueId/deny', requireBoss, (req, res) => {
    const uniqueId = String(req.params.uniqueId || '').trim();
    const user = db.setUserStatusByUniqueId(uniqueId, 'denied');
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    pushStatusToUser(uniqueId, 'denied');
    broadcastToBoss();
    res.json({ user });
  });

  app.post('/api/boss/revoke-all', requireBoss, (_req, res) => {
    const summary = db.revokeAllNonBossAccess();
    disconnectAllUsersOnRevoke();
    broadcastToBoss();
    res.json({
      ok: true,
      ...summary,
    });
  });

  const clientDistDir = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(path.join(clientDistDir, 'index.html'))) {
    app.use(express.static(clientDistDir));
    app.get(/^(?!\/api(?:\/|$)|\/ws(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  async function close(): Promise<void> {
    clearInterval(heartbeatInterval);
    for (const client of Array.from(clients)) {
      client.ws.terminate();
      clients.delete(client);
    }
    await new Promise<void>((resolve) => {
      wss.close(() => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    });
  }

  return { app, server, db, config, close };
}
