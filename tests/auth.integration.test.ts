import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, type AppInstance } from '../server/app.js';

describe('Auth, Persistent Unique ID & Boss Control System', () => {
  const instances: AppInstance[] = [];

  afterEach(async () => {
    while (instances.length > 0) {
      const inst = instances.pop();
      if (inst) await inst.close();
    }
  });

  async function bootTestServer(): Promise<{ baseUrl: string; wsBase: string }> {
    const appInstance = createApp({
      dbPath: ':memory:',
      bossPassword: 'TEST_BOSS_SECRET_2026',
      port: 0,
    });
    instances.push(appInstance);
    await new Promise<void>((resolve) => {
      appInstance.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appInstance.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      wsBase: `ws://127.0.0.1:${port}`,
    };
  }

  it('enforces username+password only, single persistent Unique ID per user, Boss approval, and Revoke All kill-switch', async () => {
    const { baseUrl, wsBase } = await bootTestServer();

    // 1. Rejects email-based login attempts
    const emailRes = await fetch(`${baseUrl}/api/auth/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'kasparov', password: 'secret', email: 'a@b.com' }),
    });
    expect(emailRes.status).toBe(400);

    // 2. User registers / requests access -> gets ONE persistent Unique ID
    const userRes1 = await fetch(`${baseUrl}/api/auth/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hikaru', password: 'password123' }),
    });
    expect(userRes1.status).toBe(200);
    const u1 = (await userRes1.json()) as {
      token: string;
      uniqueId: string;
      status: string;
    };
    expect(u1.uniqueId).toMatch(/^OCV-[A-F0-9]{4}-[A-F0-9]{6}$/);
    expect(u1.status).toBe('pending');

    // 3. Re-submitting login / access request with same user MUST reuse exact same Unique ID
    const userRes2 = await fetch(`${baseUrl}/api/auth/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hikaru', password: 'password123' }),
    });
    expect(userRes2.status).toBe(200);
    const u2 = (await userRes2.json()) as { token: string; uniqueId: string };
    expect(u2.uniqueId).toBe(u1.uniqueId);

    // 4. Wrong password is rejected
    const badPw = await fetch(`${baseUrl}/api/auth/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hikaru', password: 'wrongpassword' }),
    });
    expect(badPw.status).toBe(401);

    // 5. User cannot access Boss endpoints
    const forbidden = await fetch(`${baseUrl}/api/boss/users`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    expect(forbidden.status).toBe(403);

    // 6. Boss login with wrong vs right password
    const badBoss = await fetch(`${baseUrl}/api/auth/boss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badBoss.status).toBe(401);

    const bossLogin = await fetch(`${baseUrl}/api/auth/boss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'TEST_BOSS_SECRET_2026' }),
    });
    expect(bossLogin.status).toBe(200);
    const boss = (await bossLogin.json()) as { token: string; role: string };
    expect(boss.role).toBe('boss');

    // 7. Connect user WebSocket and listen for live Boss approval + Revoke All
    const wsMessages: Array<{ type: string; status?: string }> = [];
    const userWs = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(u2.token)}`);
    await new Promise<void>((resolve, reject) => {
      userWs.once('open', () => resolve());
      userWs.once('error', reject);
    });
    userWs.on('message', (raw) => {
      wsMessages.push(JSON.parse(raw.toString()) as { type: string; status?: string });
    });

    // Boss approves user
    const approveRes = await fetch(
      `${baseUrl}/api/boss/users/${encodeURIComponent(u1.uniqueId)}/approve`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${boss.token}` },
      }
    );
    expect(approveRes.status).toBe(200);

    await new Promise((r) => setTimeout(r, 80));
    expect(
      wsMessages.some((m) => m.type === 'ACCESS_STATUS' && m.status === 'approved')
    ).toBe(true);

    // 8. Boss executes Revoke All -> active user sessions terminated & forced logout via WS
    const closePromise = new Promise<number>((resolve) => {
      userWs.once('close', (code) => resolve(code));
    });

    const revokeRes = await fetch(`${baseUrl}/api/boss/revoke-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${boss.token}` },
    });
    expect(revokeRes.status).toBe(200);

    const closeCode = await closePromise;
    expect(closeCode).toBe(4001);
    expect(wsMessages.some((m) => m.type === 'REVOKE_ALL')).toBe(true);

    // Invalidated user token is immediately rejected by API
    const meAfterRevoke = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    expect(meAfterRevoke.status).toBe(401);

    // Boss session remains intact & user still keeps exact same persistent Unique ID
    const bossUsersRes = await fetch(`${baseUrl}/api/boss/users`, {
      headers: { Authorization: `Bearer ${boss.token}` },
    });
    expect(bossUsersRes.status).toBe(200);
    const { users } = (await bossUsersRes.json()) as {
      users: Array<{ uniqueId: string; status: string; activeSessions: number }>;
    };
    expect(users).toHaveLength(1);
    expect(users[0].uniqueId).toBe(u1.uniqueId);
    expect(users[0].status).toBe('revoked');
    expect(users[0].activeSessions).toBe(0);

    // Re-requesting access after Revoke All moves back to pending and STILL preserves same Unique ID
    const userRes3 = await fetch(`${baseUrl}/api/auth/user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hikaru', password: 'password123' }),
    });
    const u3 = (await userRes3.json()) as { uniqueId: string; status: string };
    expect(u3.uniqueId).toBe(u1.uniqueId);
    expect(u3.status).toBe('pending');
  });
});
