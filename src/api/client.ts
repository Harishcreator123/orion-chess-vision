export type AccessStatus = 'pending' | 'approved' | 'denied' | 'revoked';
export type SessionRole = 'boss' | 'user';

export interface AuthSession {
  token: string;
  role: SessionRole;
  username: string;
  uniqueId?: string;
  status?: AccessStatus;
  requestCount?: number;
}

export interface ManagedUser {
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

const TOKEN_STORAGE_KEY = 'orion_chess_session_token';

export function getStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const activeToken = token ?? getStoredToken();
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    cache: 'no-store',
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function loginBoss(password: string): Promise<AuthSession> {
  const session = await apiFetch<AuthSession>(
    '/api/auth/boss',
    {
      method: 'POST',
      body: JSON.stringify({ password }),
    },
    null
  );
  setStoredToken(session.token);
  return session;
}

export async function loginOrRequestUser(
  username: string,
  password: string
): Promise<AuthSession> {
  const session = await apiFetch<AuthSession>(
    '/api/auth/user',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
    null
  );
  setStoredToken(session.token);
  return session;
}

export async function resubmitAccessRequest(token: string): Promise<AuthSession> {
  return apiFetch<AuthSession>('/api/auth/resubmit', { method: 'POST' }, token);
}

export async function fetchCurrentSession(token: string): Promise<AuthSession> {
  return apiFetch<AuthSession>('/api/auth/me', { method: 'GET' }, token);
}

export async function logoutSession(token: string | null): Promise<void> {
  try {
    if (token) {
      await apiFetch('/api/auth/logout', { method: 'POST' }, token);
    }
  } finally {
    setStoredToken(null);
  }
}

export async function fetchBossUsers(token: string): Promise<ManagedUser[]> {
  const res = await apiFetch<{ users: ManagedUser[] }>(
    '/api/boss/users',
    { method: 'GET' },
    token
  );
  return res.users;
}

export async function approveUserAccess(
  token: string,
  uniqueId: string
): Promise<ManagedUser> {
  const res = await apiFetch<{ user: ManagedUser }>(
    `/api/boss/users/${encodeURIComponent(uniqueId)}/approve`,
    { method: 'POST' },
    token
  );
  return res.user;
}

export async function denyUserAccess(
  token: string,
  uniqueId: string
): Promise<ManagedUser> {
  const res = await apiFetch<{ user: ManagedUser }>(
    `/api/boss/users/${encodeURIComponent(uniqueId)}/deny`,
    { method: 'POST' },
    token
  );
  return res.user;
}

export async function revokeAllUsersAccess(
  token: string
): Promise<{ ok: boolean; terminatedSessionsCount: number; revokedUsersCount: number }> {
  return apiFetch('/api/boss/revoke-all', { method: 'POST' }, token);
}
