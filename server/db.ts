import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type AccessStatus = 'pending' | 'approved' | 'denied' | 'revoked';
export type SessionRole = 'boss' | 'user';

export interface UserRecord {
  id: number;
  username: string;
  uniqueId: string;
  status: AccessStatus;
  requestCount: number;
  activeSessions: number;
  createdAt: string;
  updatedAt: string;
  lastRequestAt: string;
}

export interface SessionIdentity {
  token: string;
  role: SessionRole;
  username: string;
  uniqueId?: string;
  status?: AccessStatus;
  requestCount?: number;
  userId?: number;
}

interface RawUserRow {
  id: number;
  username: string;
  username_norm: string;
  password_hash: string;
  unique_id: string;
  status: AccessStatus;
  request_count: number;
  created_at: string;
  updated_at: string;
  last_request_at: string;
}

interface RawSessionJoinRow {
  token: string;
  role: SessionRole;
  user_id: number | null;
  expires_at: string;
  username: string | null;
  unique_id: string | null;
  status: AccessStatus | null;
  request_count: number | null;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hashHex] = stored.split(':');
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function timingSafeCompareSecret(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(input, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function generateUniqueUserId(): string {
  const partA = crypto.randomBytes(2).toString('hex').toUpperCase();
  const partB = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `OCV-${partA}-${partB}`;
}

export class AccessDatabase {
  private readonly db: DatabaseSync;
  private readonly sessionTtlMs: number;

  constructor(dbPath: string, sessionTtlMs: number) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.sessionTtlMs = sessionTtlMs;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        username_norm TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        unique_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'denied', 'revoked')) DEFAULT 'pending',
        request_count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_request_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK(role IN ('boss', 'user')),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
    `);
  }

  close(): void {
    this.db.close();
  }

  private createSession(role: SessionRole, userId: number | null): string {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + this.sessionTtlMs).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token, role, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(token, role, userId, createdAt, expiresAt);
    return token;
  }

  createBossSession(): SessionIdentity {
    const token = this.createSession('boss', null);
    return {
      token,
      role: 'boss',
      username: 'Boss',
    };
  }

  /**
   * Authenticates or registers a non-Boss user using username + password only.
   * Generates ONE persistent Unique ID on first creation and ALWAYS reuses that
   * exact Unique ID on subsequent logins or re-requests.
   */
  authenticateOrRequestUser(username: string, password: string): {
    identity?: SessionIdentity;
    error?: string;
    isNewRequest: boolean;
  } {
    const cleanName = username.trim();
    const normName = cleanName.toLowerCase();
    const nowIso = new Date().toISOString();

    const existing = this.db
      .prepare('SELECT * FROM users WHERE username_norm = ?')
      .get(normName) as RawUserRow | undefined;

    if (!existing) {
      let uniqueId = generateUniqueUserId();
      while (this.db.prepare('SELECT 1 FROM users WHERE unique_id = ?').get(uniqueId)) {
        uniqueId = generateUniqueUserId();
      }
      const pwHash = hashPassword(password);
      const info = this.db
        .prepare(
          `INSERT INTO users (username, username_norm, password_hash, unique_id, status, request_count, created_at, updated_at, last_request_at)
           VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?)`
        )
        .run(cleanName, normName, pwHash, uniqueId, nowIso, nowIso, nowIso);

      const userId = Number(info.lastInsertRowid);
      const token = this.createSession('user', userId);
      return {
        isNewRequest: true,
        identity: {
          token,
          role: 'user',
          username: cleanName,
          uniqueId,
          status: 'pending',
          requestCount: 1,
          userId,
        },
      };
    }

    if (!verifyPassword(password, existing.password_hash)) {
      return { error: 'Invalid username or password.', isNewRequest: false };
    }

    // Reuse existing persistent Unique ID unconditionally; transition denied/revoked back to pending.
    let nextStatus: AccessStatus = existing.status;
    let nextRequestCount = existing.request_count;
    let isNewRequest = false;

    if (existing.status === 'revoked' || existing.status === 'denied') {
      nextStatus = 'pending';
      nextRequestCount = existing.request_count + 1;
      isNewRequest = true;
    } else if (existing.status === 'pending') {
      nextRequestCount = existing.request_count + 1;
      isNewRequest = true;
    }

    this.db
      .prepare(
        `UPDATE users
         SET status = ?, request_count = ?, updated_at = ?, last_request_at = ?
         WHERE id = ?`
      )
      .run(nextStatus, nextRequestCount, nowIso, nowIso, existing.id);

    const token = this.createSession('user', existing.id);
    return {
      isNewRequest,
      identity: {
        token,
        role: 'user',
        username: existing.username,
        uniqueId: existing.unique_id,
        status: nextStatus,
        requestCount: nextRequestCount,
        userId: existing.id,
      },
    };
  }

  /**
   * Allows a currently logged-in denied user to re-submit an access request
   * while preserving their exact single Unique ID.
   */
  resubmitAccessRequest(token: string): SessionIdentity | null {
    const identity = this.getSession(token);
    if (!identity || identity.role !== 'user' || !identity.userId) return null;
    const nowIso = new Date().toISOString();
    const user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(identity.userId) as RawUserRow | undefined;
    if (!user) return null;

    if (user.status === 'denied' || user.status === 'revoked') {
      const nextCount = user.request_count + 1;
      this.db
        .prepare(
          `UPDATE users
           SET status = 'pending', request_count = ?, updated_at = ?, last_request_at = ?
           WHERE id = ?`
        )
        .run(nextCount, nowIso, nowIso, user.id);

      return {
        ...identity,
        status: 'pending',
        requestCount: nextCount,
      };
    }

    return identity;
  }

  getSession(token: string): SessionIdentity | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT s.token, s.role, s.user_id, s.expires_at,
                u.username, u.unique_id, u.status, u.request_count
         FROM sessions s
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`
      )
      .get(token) as RawSessionJoinRow | undefined;

    if (!row) return null;

    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }

    if (row.role === 'boss') {
      return {
        token: row.token,
        role: 'boss',
        username: 'Boss',
      };
    }

    if (!row.user_id || !row.username || !row.unique_id || !row.status || row.status === 'revoked') {
      return null;
    }

    return {
      token: row.token,
      role: 'user',
      username: row.username,
      uniqueId: row.unique_id,
      status: row.status,
      requestCount: row.request_count ?? 1,
      userId: row.user_id,
    };
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  listUsers(): UserRecord[] {
    const nowIso = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT u.id, u.username, u.unique_id, u.status, u.request_count,
                u.created_at, u.updated_at, u.last_request_at,
                (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
         FROM users u
         ORDER BY
           CASE u.status
             WHEN 'pending' THEN 0
             WHEN 'approved' THEN 1
             WHEN 'denied' THEN 2
             ELSE 3
           END,
           u.updated_at DESC`
      )
      .all(nowIso) as Array<{
        id: number;
        username: string;
        unique_id: string;
        status: AccessStatus;
        request_count: number;
        created_at: string;
        updated_at: string;
        last_request_at: string;
        active_sessions: number;
      }>;

    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      uniqueId: r.unique_id,
      status: r.status,
      requestCount: r.request_count,
      activeSessions: r.active_sessions,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      lastRequestAt: r.last_request_at,
    }));
  }

  setUserStatusByUniqueId(uniqueId: string, status: 'approved' | 'denied'): UserRecord | null {
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE users SET status = ?, updated_at = ? WHERE unique_id = ?')
      .run(status, nowIso, uniqueId);
    if (res.changes === 0) return null;

    const users = this.listUsers();
    return users.find((u) => u.uniqueId === uniqueId) ?? null;
  }

  /**
   * Kill-switch: Immediately invalidates every non-Boss session and resets all
   * users to 'revoked' while preserving every user's single persistent Unique ID.
   */
  revokeAllNonBossAccess(): { terminatedSessionsCount: number; revokedUsersCount: number } {
    const nowIso = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const delRes = this.db.prepare("DELETE FROM sessions WHERE role != 'boss'").run();
      const updRes = this.db
        .prepare("UPDATE users SET status = 'revoked', updated_at = ? WHERE status != 'revoked'")
        .run(nowIso);
      this.db.exec('COMMIT');
      return {
        terminatedSessionsCount: Number(delRes.changes),
        revokedUsersCount: Number(updRes.changes),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
