import React, { useCallback, useEffect, useState } from 'react';
import {
  approveUserAccess,
  denyUserAccess,
  fetchBossUsers,
  fetchCurrentSession,
  getStoredToken,
  logoutSession,
  resubmitAccessRequest,
  revokeAllUsersAccess,
  setStoredToken,
  type AuthSession,
  type ManagedUser,
} from './api/client';
import { SmokeBackdrop, type SmokeReactiveTone } from './components/SmokeBackdrop';
import { AuthGate } from './components/AuthGate';
import { WaitingApprovalScreen } from './components/WaitingApprovalScreen';
import { BossDashboard } from './components/BossDashboard';
import { ChessWorkspace } from './components/ChessWorkspace';

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [booting, setBooting] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [bossUsers, setBossUsers] = useState<ManagedUser[]>([]);
  const [bossView, setBossView] = useState<'dashboard' | 'board'>('dashboard');
  const [smokeReactiveTone, setSmokeReactiveTone] = useState<SmokeReactiveTone>('idle');

  const forceLogout = useCallback((reason?: string) => {
    setStoredToken(null);
    setSession(null);
    setBossUsers([]);
    setWsConnected(false);
    setSmokeReactiveTone('idle');
    if (reason) setAuthNotice(reason);
  }, []);

  // Hydrate existing tab session on load
  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }

    fetchCurrentSession(token)
      .then((me) => {
        setSession({ ...me, token });
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => {
        setBooting(false);
      });
  }, []);

  // Live WebSocket listener for instant Boss approval/denial and Revoke All logout
  useEffect(() => {
    if (!session?.token) return;

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(
        session.token
      )}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (!cancelled) setWsConnected(true);
      };

      ws.onmessage = (ev) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            users?: ManagedUser[];
            status?: AuthSession['status'];
            message?: string;
            reason?: string;
          };

          if (msg.type === 'USERS_SYNC' && Array.isArray(msg.users)) {
            setBossUsers(msg.users);
          } else if (msg.type === 'ACCESS_STATUS' && msg.status) {
            setSession((prev) =>
              prev ? { ...prev, status: msg.status } : prev
            );
          } else if (msg.type === 'REVOKE_ALL') {
            forceLogout(
              msg.message ||
                'All active sessions were revoked by Boss. Please sign in to request access again.'
            );
          } else if (msg.type === 'UNAUTHORIZED') {
            forceLogout(msg.reason || 'Session expired or revoked.');
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = (ev) => {
        if (cancelled) return;
        setWsConnected(false);
        if (ev.code === 4001) {
          forceLogout('Your access session was revoked by Boss.');
          return;
        }
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();

    // Backup lightweight session heartbeat check every 5s
    const heartbeat = setInterval(() => {
      if (cancelled) return;
      fetchCurrentSession(session.token)
        .then((me) => {
          if (cancelled) return;
          setSession((prev) => (prev ? { ...prev, ...me } : prev));
          if (me.role === 'boss') {
            void fetchBossUsers(session.token).then((u) => {
              if (!cancelled) setBossUsers(u);
            });
          }
        })
        .catch((err: Error & { status?: number }) => {
          if (!cancelled && err.status === 401) {
            forceLogout('Access revoked or session expired. Please sign in again.');
          }
        });
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(heartbeat);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
      setWsConnected(false);
    };
  }, [forceLogout, session?.token]);

  async function handleSignOut(): Promise<void> {
    const token = session?.token ?? null;
    await logoutSession(token);
    setSession(null);
    setBossUsers([]);
    setAuthNotice(null);
    setSmokeReactiveTone('idle');
  }

  async function handleResubmit(): Promise<void> {
    if (!session?.token) return;
    const updated = await resubmitAccessRequest(session.token);
    setSession((prev) => (prev ? { ...prev, ...updated } : updated));
  }

  return (
    <div className="relative min-h-screen text-slate-100">
      <SmokeBackdrop reactiveTone={smokeReactiveTone} />

      {booting ? (
        <div className="flex min-h-screen items-center justify-center">
          <div className="glass-panel rounded-2xl px-6 py-4 text-sm text-slate-300">
            Restoring encrypted session…
          </div>
        </div>
      ) : !session ? (
        <AuthGate
          notice={authNotice}
          onAuthenticated={(nextSession) => {
            setAuthNotice(null);
            setBossView('dashboard');
            setSession(nextSession);
          }}
        />
      ) : session.role === 'boss' ? (
        bossView === 'dashboard' ? (
          <BossDashboard
            users={bossUsers}
            wsConnected={wsConnected}
            onApprove={async (uniqueId) => {
              await approveUserAccess(session.token, uniqueId);
              setBossUsers(await fetchBossUsers(session.token));
            }}
            onDeny={async (uniqueId) => {
              await denyUserAccess(session.token, uniqueId);
              setBossUsers(await fetchBossUsers(session.token));
            }}
            onRevokeAll={async () => {
              const res = await revokeAllUsersAccess(session.token);
              setBossUsers(await fetchBossUsers(session.token));
              return res;
            }}
            onOpenBoard={() => setBossView('board')}
            onSignOut={handleSignOut}
          />
        ) : (
          <ChessWorkspace
            session={session}
            onBackToBossDashboard={() => {
              setSmokeReactiveTone('idle');
              setBossView('dashboard');
            }}
            onReactiveSmokeTone={setSmokeReactiveTone}
            onSignOut={handleSignOut}
          />
        )
      ) : session.status !== 'approved' ? (
        <WaitingApprovalScreen
          session={session}
          wsConnected={wsConnected}
          onResubmit={handleResubmit}
          onSignOut={handleSignOut}
        />
      ) : (
        <ChessWorkspace
          session={session}
          onReactiveSmokeTone={setSmokeReactiveTone}
          onSignOut={handleSignOut}
        />
      )}
    </div>
  );
};

export default App;
