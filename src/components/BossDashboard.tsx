import React, { useState } from 'react';
import {
  CheckCircle2,
  Crown,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Swords,
  Users,
  XCircle,
} from 'lucide-react';
import type { ManagedUser } from '../api/client';

interface BossDashboardProps {
  users: ManagedUser[];
  wsConnected: boolean;
  onApprove: (uniqueId: string) => Promise<void>;
  onDeny: (uniqueId: string) => Promise<void>;
  onRevokeAll: () => Promise<{ terminatedSessionsCount: number; revokedUsersCount: number }>;
  onOpenBoard: () => void;
  onSignOut: () => Promise<void>;
}

const STATUS_STYLE: Record<ManagedUser['status'], string> = {
  pending: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  approved: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
  denied: 'border-rose-400/40 bg-rose-500/15 text-rose-200',
  revoked: 'border-slate-500/40 bg-slate-700/35 text-slate-300',
};

export const BossDashboard: React.FC<BossDashboardProps> = ({
  users,
  wsConnected,
  onApprove,
  onDeny,
  onRevokeAll,
  onOpenBoard,
  onSignOut,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const approvedCount = users.filter((u) => u.status === 'approved').length;
  const activeSessionsTotal = users.reduce((acc, u) => acc + u.activeSessions, 0);

  async function handleApprove(uniqueId: string): Promise<void> {
    setBusyId(uniqueId);
    setFeedback(null);
    try {
      await onApprove(uniqueId);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeny(uniqueId: string): Promise<void> {
    setBusyId(uniqueId);
    setFeedback(null);
    try {
      await onDeny(uniqueId);
    } finally {
      setBusyId(null);
    }
  }

  async function handleRevokeAllClick(): Promise<void> {
    setRevoking(true);
    setFeedback(null);
    try {
      const res = await onRevokeAll();
      setFeedback(
        `Kill-switch executed: invalidated ${res.terminatedSessionsCount} active session(s) and reset ${res.revokedUsersCount} user(s).`
      );
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div className="mx-auto min-h-screen max-w-7xl px-4 py-6 sm:px-6">
      {/* Prominent Welcome Boss Banner */}
      <header className="glass-panel mb-6 flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-amber-400/30 px-6 py-5">
        <div className="flex items-center gap-4">
          <div className="flex h-13 w-13 items-center justify-center rounded-2xl border border-amber-400/45 bg-gradient-to-br from-amber-500/30 via-orange-500/20 to-violet-500/25 text-amber-200 shadow-lg">
            <Crown className="h-7 w-7" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-extrabold tracking-tight text-white">
                Welcome Boss
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                <Sparkles className="h-3 w-3" />
                {wsConnected ? 'Live Sync Active' : 'Syncing…'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-300">
              Boss Control Dashboard • Manage Persistent Unique IDs, Approve/Deny Requests, or Execute Global Revoke
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenBoard}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Swords className="h-4 w-4" />
            Open Tactical Chess Board
          </button>

          <button
            type="button"
            disabled={revoking}
            onClick={() => void handleRevokeAllClick()}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-red-500 px-4 py-2.5 text-xs font-bold text-white shadow-[0_8px_24px_rgba(239,68,68,0.38)] transition hover:brightness-110 disabled:opacity-60"
          >
            <ShieldAlert className="h-4 w-4" />
            {revoking ? 'Revoking…' : 'Revoke All'}
          </button>

          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-white/10"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {feedback && (
        <div className="mb-5 flex items-center gap-2.5 rounded-2xl border border-rose-400/40 bg-rose-500/15 px-4 py-3 text-xs font-medium text-rose-100">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-300" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Telemetry Summary Strip */}
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Pending Requests</span>
            <ShieldAlert className="h-4 w-4 text-amber-300" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {pendingCount}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Approved Accounts</span>
            <ShieldCheck className="h-4 w-4 text-emerald-300" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {approvedCount}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Non-Boss Sessions</span>
            <Users className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {activeSessionsTotal}
          </div>
        </div>
      </div>

      {/* User Access Table */}
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Registered Users &amp; Access Queue
            </h2>
            <p className="text-xs text-slate-400">
              Each username is permanently bound to a single Unique ID across all access requests.
            </p>
          </div>
          <span className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-300 tabular-nums">
            Total: {users.length}
          </span>
        </div>

        {users.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            No user access requests yet. When a user signs in with their username and password, they will appear here immediately.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/10 bg-slate-950/45 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <tr>
                  <th className="px-6 py-3.5">Username</th>
                  <th className="px-6 py-3.5">Persistent Unique ID</th>
                  <th className="px-6 py-3.5">Status</th>
                  <th className="px-6 py-3.5">Requests</th>
                  <th className="px-6 py-3.5">Active Sessions</th>
                  <th className="px-6 py-3.5 text-right">Boss Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {users.map((u) => {
                  const isBusy = busyId === u.uniqueId;
                  return (
                    <tr key={u.uniqueId} className="transition hover:bg-white/[0.03]">
                      <td className="px-6 py-4 font-semibold text-white">
                        {u.username}
                      </td>
                      <td className="px-6 py-4">
                        <span className="rounded-lg border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-1 font-mono text-xs font-semibold text-cyan-200">
                          {u.uniqueId}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${STATUS_STYLE[u.status]}`}
                        >
                          {u.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-xs text-slate-300 tabular-nums">
                        {u.requestCount}
                      </td>
                      <td className="px-6 py-4 text-xs text-slate-300 tabular-nums">
                        {u.activeSessions}
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={isBusy || u.status === 'approved'}
                            onClick={() => void handleApprove(u.uniqueId)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || u.status === 'denied'}
                            onClick={() => void handleDeny(u.uniqueId)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Deny
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
