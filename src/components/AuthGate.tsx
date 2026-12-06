import React, { useState } from 'react';
import { Crown, KeyRound, Lock, Shield, User, AlertCircle, ArrowRight } from 'lucide-react';
import { loginBoss, loginOrRequestUser, type AuthSession } from '../api/client';

interface AuthGateProps {
  notice: string | null;
  onAuthenticated: (session: AuthSession) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ notice, onAuthenticated }) => {
  const [mode, setMode] = useState<'user' | 'boss'>('user');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [bossPassword, setBossPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (mode === 'boss') {
        const session = await loginBoss(bossPassword);
        onAuthenticated(session);
      } else {
        const session = await loginOrRequestUser(username, password);
        onAuthenticated(session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="glass-panel w-full max-w-md overflow-hidden rounded-3xl p-7">
        {/* Brand Header */}
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-400/35 bg-gradient-to-br from-emerald-500/25 via-indigo-500/20 to-violet-500/25 shadow-lg">
            <Shield className="h-7 w-7 text-emerald-300" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white">
            O.R.I.O.N. Chess Vision
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Real-Time Camera Tactical Analysis • Stockfish 19 (3500+ Elo)
          </p>
        </div>

        {/* Revocation / Session Notice */}
        {notice && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs text-amber-100">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>{notice}</span>
          </div>
        )}

        {/* Mode Switcher: User vs Boss */}
        <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-slate-950/60 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('user');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'user'
                ? 'bg-gradient-to-r from-emerald-500/25 to-cyan-500/25 text-emerald-200 ring-1 ring-emerald-400/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <User className="h-3.5 w-3.5" />
            User Access
          </button>

          <button
            type="button"
            onClick={() => {
              setMode('boss');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'boss'
                ? 'bg-gradient-to-r from-amber-500/25 to-violet-500/25 text-amber-200 ring-1 ring-amber-400/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crown className="h-3.5 w-3.5" />
            Boss Login
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {mode === 'user' ? (
            <>
              <div>
                <label
                  htmlFor="username-input"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="username-input"
                    type="text"
                    required
                    minLength={2}
                    maxLength={32}
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter your username (e.g. Magnus_01)"
                    className="w-full rounded-xl border border-white/12 bg-slate-950/70 py-2.5 pr-3 pl-9 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-400/60 focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="user-password-input"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="user-password-input"
                    type="password"
                    required
                    minLength={4}
                    maxLength={128}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-xl border border-white/12 bg-slate-950/70 py-2.5 pr-3 pl-9 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-400/60 focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Username + password only. One persistent Unique ID is bound to your account across all requests.
                </p>
              </div>
            </>
          ) : (
            <div>
              <label
                htmlFor="boss-password-input"
                className="mb-1.5 block text-xs font-medium text-amber-200"
              >
                Boss Command Password
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-amber-300" />
                <input
                  id="boss-password-input"
                  type="password"
                  required
                  minLength={4}
                  maxLength={128}
                  autoComplete="current-password"
                  value={bossPassword}
                  onChange={(e) => setBossPassword(e.target.value)}
                  placeholder="Enter Boss password"
                  className="w-full rounded-xl border border-amber-400/25 bg-slate-950/70 py-2.5 pr-3 pl-9 text-sm text-white placeholder-slate-500 outline-none transition focus:border-amber-400/65 focus:ring-2 focus:ring-amber-500/20"
                />
              </div>
              <p className="mt-1.5 text-[11px] text-slate-400">
                Unlocks Boss Control Dashboard, user approval queue, and instant Revoke All kill-switch.
              </p>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className={`flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold shadow-lg transition disabled:opacity-60 ${
              mode === 'boss'
                ? 'bg-gradient-to-r from-amber-400 via-orange-400 to-rose-400 text-slate-950 hover:brightness-110'
                : 'bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 hover:brightness-110'
            }`}
          >
            {submitting ? (
              'Authenticating…'
            ) : mode === 'boss' ? (
              <>
                Enter Boss Command
                <ArrowRight className="h-4 w-4" />
              </>
            ) : (
              <>
                Request / Enter Workspace
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
