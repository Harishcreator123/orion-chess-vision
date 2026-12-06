import React, { useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Fingerprint,
  LogOut,
  RefreshCw,
  ShieldX,
  Wifi,
} from 'lucide-react';
import type { AuthSession } from '../api/client';

interface WaitingApprovalScreenProps {
  session: AuthSession;
  wsConnected: boolean;
  onResubmit: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export const WaitingApprovalScreen: React.FC<WaitingApprovalScreenProps> = ({
  session,
  wsConnected,
  onResubmit,
  onSignOut,
}) => {
  const [copied, setCopied] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);

  const isDenied = session.status === 'denied';

  async function handleCopyId(): Promise<void> {
    if (!session.uniqueId) return;
    try {
      await navigator.clipboard.writeText(session.uniqueId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  }

  async function handleResubmit(): Promise<void> {
    setResubmitting(true);
    try {
      await onResubmit();
    } finally {
      setResubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="glass-panel w-full max-w-lg rounded-3xl p-8 text-center">
        <div
          className={`mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border ${
            isDenied
              ? 'border-rose-400/40 bg-rose-500/15 text-rose-300'
              : 'border-amber-400/40 bg-amber-500/15 text-amber-300'
          }`}
        >
          {isDenied ? <ShieldX className="h-8 w-8" /> : <Clock className="h-8 w-8" />}
        </div>

        <h1 className="text-2xl font-bold tracking-tight text-white">
          {isDenied ? 'Access Request Denied' : 'Waiting for Boss Approval'}
        </h1>
        <p className="mt-2 text-sm text-slate-300">
          {isDenied
            ? 'Boss has denied your current request. You can submit a new request using your same persistent Unique ID.'
            : 'Your session is queued in the Boss Command Dashboard. This screen unlocks automatically the instant Boss approves you.'}
        </p>

        {/* Identity Card: Username + Single Persistent Unique ID */}
        <div className="glass-subcard mt-6 space-y-3 rounded-2xl p-4 text-left">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="text-xs font-medium text-slate-400">Username</span>
            <span className="font-semibold text-white">{session.username}</span>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                <Fingerprint className="h-3.5 w-3.5 text-cyan-300" />
                Persistent Unique ID
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                Permanently assigned to your account (never changes)
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyId()}
              className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/35 bg-cyan-500/10 px-3 py-1.5 font-mono text-sm font-bold text-cyan-200 transition hover:bg-cyan-500/20"
            >
              {session.uniqueId}
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-300" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-cyan-300" />
              )}
            </button>
          </div>
        </div>

        {/* Real-time status footer */}
        <div className="mt-5 flex items-center justify-center gap-2 text-xs">
          <Wifi
            className={`h-3.5 w-3.5 ${
              wsConnected ? 'text-emerald-400' : 'text-amber-400'
            }`}
          />
          <span className="text-slate-300">
            {wsConnected
              ? 'Live WebSocket active — waiting for Boss decision'
              : 'Polling server status in real time…'}
          </span>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {isDenied && (
            <button
              type="button"
              disabled={resubmitting}
              onClick={() => void handleResubmit()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-lg transition hover:brightness-110 disabled:opacity-60"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {resubmitting ? 'Requesting…' : 'Request Approval Again'}
            </button>
          )}

          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};
