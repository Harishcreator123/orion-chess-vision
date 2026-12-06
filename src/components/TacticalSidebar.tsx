import React from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  Cpu,
  Crosshair,
  Eye,
  Lock,
  ShieldAlert,
  Sparkles,
  Swords,
  Zap,
} from 'lucide-react';
import type { Color, Move } from 'chess.js';
import type { MoveGradeInfo } from '../engine/moveGrading';
import type { EngineAnalysisResult } from '../engine/stockfishService';
import type { TacticalScanResult } from '../engine/tacticalAnalyzer';
import { formatEvalLabel } from '../engine/uciParser';
import type { PersistentArrow } from './ChessBoard';

interface TacticalSidebarProps {
  userColor: Color;
  turn: Color;
  moveHistory: Move[];
  engineResult: EngineAnalysisResult | null;
  persistentArrow: PersistentArrow | null;
  latestMoveGrade: MoveGradeInfo | null;
  greatOrBestCount: number;
  tacticalScan: TacticalScanResult;
  engineReady: boolean;
  engineError: string | null;
}

function evalToBarPercent(cp: number | null, mateIn: number | null): number {
  if (mateIn !== null) {
    return mateIn >= 0 ? 97 : 3;
  }
  if (cp === null) return 50;
  const clamped = Math.max(-1000, Math.min(1000, cp));
  const pct = 50 + 46 * Math.tanh(clamped / 420);
  return Math.round(pct);
}

export const TacticalSidebar: React.FC<TacticalSidebarProps> = ({
  userColor,
  turn,
  moveHistory,
  engineResult,
  persistentArrow,
  latestMoveGrade,
  greatOrBestCount,
  tacticalScan,
  engineReady,
  engineError,
}) => {
  const isUserTurn = turn === userColor;
  const evalLabel = engineResult
    ? formatEvalLabel(engineResult.evalCpForUser, engineResult.mateInForUser)
    : '0.00';
  const barPct = engineResult
    ? evalToBarPercent(engineResult.evalCpForUser, engineResult.mateInForUser)
    : 50;

  const totalThreatCount =
    tacticalScan.pins.length +
    tacticalScan.forks.length +
    tacticalScan.directAttacks.length +
    tacticalScan.discoveredThreats.length;

  const movePairs: Array<{ moveNum: number; white?: Move; black?: Move }> = [];
  for (let i = 0; i < moveHistory.length; i += 2) {
    movePairs.push({
      moveNum: i / 2 + 1,
      white: moveHistory[i],
      black: moveHistory[i + 1],
    });
  }

  return (
    <aside className="glass-panel flex h-full flex-col overflow-hidden rounded-2xl">
      {/* Header: Engine Telemetry & Turn Status */}
      <div className="border-b border-white/10 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/30 bg-emerald-500/15 text-emerald-300">
              <Cpu className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-white">
                Tactical Intelligence
              </h2>
              <p className="text-[11px] text-slate-400">
                Stockfish 19 WASM • Skill 20 • 3500+ Elo
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide ${
              isUserTurn
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                : 'border-amber-400/40 bg-amber-500/15 text-amber-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isUserTurn ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {isUserTurn ? 'YOUR TURN' : 'OPPONENT TURN'}
          </span>
        </div>

        {/* Eval Bar (User Perspective) */}
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">
              Position Evaluation (Your Side)
            </span>
            <div className="flex items-center gap-2 tabular-nums">
              {engineResult && (
                <span className="text-slate-400">
                  D{engineResult.depth} • {(engineResult.elapsedMs / 1000).toFixed(1)}s
                  {engineResult.isSearching ? '…' : ''}
                </span>
              )}
              <span
                className={`rounded px-1.5 py-0.5 font-mono font-bold ${
                  (engineResult?.evalCpForUser ?? 0) >= 0 ||
                  (engineResult?.mateInForUser ?? 0) > 0
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {evalLabel}
              </span>
            </div>
          </div>
          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-rose-950/70 ring-1 ring-white/10">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 transition-all duration-300"
              style={{ width: `${barPct}%` }}
            />
            <div className="absolute top-0 bottom-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-white/40" />
          </div>
        </div>
      </div>

      {/* Scrollable Intelligence Feed */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {engineError && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-xs text-rose-200">
            Engine error: {engineError}
          </div>
        )}

        {/* User Move Quality Badge (! Great Move / ★ Best Move) */}
        {latestMoveGrade && (
          <section
            className={`rounded-xl border p-3 ${
              latestMoveGrade.grade === 'great'
                ? 'border-amber-300/45 bg-gradient-to-r from-amber-500/18 via-emerald-500/15 to-cyan-500/15'
                : latestMoveGrade.grade === 'best'
                  ? 'border-emerald-400/40 bg-emerald-500/12'
                  : 'border-white/12 bg-slate-900/65'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    latestMoveGrade.grade === 'great'
                      ? 'bg-gradient-to-r from-amber-400 to-cyan-300 text-slate-950'
                      : latestMoveGrade.grade === 'best'
                        ? 'bg-emerald-400 text-slate-950'
                        : 'bg-slate-700 text-slate-100'
                  }`}
                >
                  <Award className="h-3 w-3" />
                  {latestMoveGrade.badgeLabel}
                </span>
                <span className="font-mono text-sm font-bold text-white">
                  {latestMoveGrade.san}
                </span>
              </div>
              <span className="rounded bg-slate-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 tabular-nums">
                Great/Best: {greatOrBestCount}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-200">
              {latestMoveGrade.reason}
            </p>
          </section>
        )}

        {/* Section 1: Best Move & Purpose (User Side Only — Never Suggests Opponent Moves) */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-emerald-300 uppercase">
              <Sparkles className="h-3.5 w-3.5" />
              {isUserTurn ? 'Best Move & Purpose' : "Awaiting Opponent's Move"}
            </div>
            {isUserTurn && engineResult?.isSearching && (
              <span className="inline-flex items-center gap-1 text-[11px] text-cyan-300">
                <Activity className="h-3 w-3" />
                Deepening (≤10s)
              </span>
            )}
          </div>

          {!isUserTurn ? (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-3 text-xs text-amber-100">
                <div className="font-semibold text-amber-200">
                  Awaiting Opponent&apos;s Move
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                  Engine recommendations are strictly reserved for your side. Stockfish 19 will compute your next optimal move immediately once the opponent plays.
                </p>
              </div>
              {persistentArrow && persistentArrow.phase === 'locked' && (
                <div className="flex items-center justify-between rounded-lg border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] text-cyan-200">
                  <span>
                    Locked Arrow:{' '}
                    <strong className="font-mono">{persistentArrow.san}</strong> (
                    {persistentArrow.from}→{persistentArrow.to})
                  </span>
                  <span className="text-[10px] text-cyan-300/85">Locked</span>
                </div>
              )}
            </div>
          ) : !engineReady && !engineResult ? (
            <p className="text-xs text-slate-400">
              Initializing Stockfish 19 NNUE Web Worker…
            </p>
          ) : tacticalScan.isCheckmate ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-200">
              Checkmate on board. Start a new match to continue.
            </div>
          ) : tacticalScan.isStalemate || tacticalScan.isDraw ? (
            <div className="rounded-lg border border-slate-500/30 bg-slate-700/20 p-2.5 text-xs font-medium text-slate-200">
              Game drawn ({tacticalScan.isStalemate ? 'Stalemate' : 'Draw rule'}).
            </div>
          ) : engineResult?.bestMove ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3 py-2">
                <div className="flex items-baseline gap-2.5">
                  <span className="font-mono text-xl font-bold text-white">
                    {engineResult.bestMove.san}
                  </span>
                  <span className="font-mono text-xs text-emerald-300">
                    {engineResult.bestMove.from} → {engineResult.bestMove.to}
                  </span>
                </div>
                <span className="rounded-md bg-emerald-400/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-200 uppercase">
                  Play Move
                </span>
              </div>

              <ul className="space-y-1.5">
                {engineResult.bestMove.purposes.map((reason, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 text-xs leading-relaxed text-slate-200"
                  >
                    <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>

              {engineResult.pvLines.length > 0 && (
                <div className="space-y-1 border-t border-white/10 pt-2">
                  <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                    MultiPV Top Engine Lines
                  </div>
                  {engineResult.pvLines.map((pv) => (
                    <div
                      key={pv.multipv}
                      className="flex items-center justify-between gap-2 rounded bg-slate-950/55 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-mono text-slate-300">
                        <span className="mr-1.5 text-slate-500">#{pv.multipv}</span>
                        {pv.sanLine.join(' ')}
                      </span>
                      <span className="shrink-0 font-mono font-semibold text-cyan-300 tabular-nums">
                        {formatEvalLabel(pv.evalCpForUser, pv.mateInForUser)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">Calculating optimal continuation…</p>
          )}
        </section>

        {/* Section 2: Opponent Threat & Pin Scanner */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-amber-300 uppercase">
              <ShieldAlert className="h-3.5 w-3.5" />
              Opponent Threat &amp; Pin Scanner
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                totalThreatCount > 0 || tacticalScan.inCheck
                  ? 'bg-rose-500/20 text-rose-300'
                  : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {tacticalScan.inCheck
                ? 'CHECK!'
                : totalThreatCount > 0
                  ? `${totalThreatCount} Alert${totalThreatCount === 1 ? '' : 's'}`
                  : 'Clear'}
            </span>
          </div>

          <div className="space-y-2">
            {tacticalScan.inCheck && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/50 bg-rose-500/20 p-2.5 text-xs text-rose-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <div>
                  <div className="font-semibold">King Under Direct Check!</div>
                  <div className="text-[11px] text-rose-200">
                    You must resolve the check immediately before any other plan.
                  </div>
                </div>
              </div>
            )}

            {/* Pins (Absolute & Relative) */}
            {tacticalScan.pins.map((pin, idx) => (
              <div
                key={`pin-${idx}`}
                className={`rounded-lg border p-2.5 text-xs ${
                  pin.kind === 'absolute'
                    ? 'border-rose-500/40 bg-rose-500/12 text-rose-100'
                    : 'border-amber-500/35 bg-amber-500/10 text-amber-100'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold tracking-wide uppercase">
                    {pin.kind === 'absolute' ? 'Absolute Pin (King)' : 'Relative Pin'}
                  </span>
                  <span className="font-mono text-[11px] opacity-85">
                    {pin.pinnerSquare} ➔ {pin.pinnedSquare} ➔ {pin.targetSquare}
                  </span>
                </div>
                <p className="text-[11px] leading-snug opacity-95">{pin.description}</p>
              </div>
            ))}

            {/* Forks */}
            {tacticalScan.forks.map((fork, idx) => (
              <div
                key={`fork-${idx}`}
                className="rounded-lg border border-rose-500/45 bg-rose-500/15 p-2.5 text-xs text-rose-100"
              >
                <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold tracking-wide text-rose-300 uppercase">
                  <Swords className="h-3.5 w-3.5" />
                  Double Attack / Fork ({fork.forkerSquare})
                </div>
                <p className="text-[11px] leading-snug">{fork.description}</p>
              </div>
            ))}

            {/* Direct Attacks */}
            {tacticalScan.directAttacks.map((atk, idx) => (
              <div
                key={`atk-${idx}`}
                className={`rounded-lg border p-2.5 text-xs ${
                  atk.severity === 'critical'
                    ? 'border-rose-500/40 bg-rose-500/12 text-rose-100'
                    : atk.severity === 'high'
                      ? 'border-orange-500/35 bg-orange-500/10 text-orange-100'
                      : 'border-slate-600/50 bg-slate-800/60 text-slate-200'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold tracking-wide uppercase">
                    Direct Attack on {atk.targetSquare}
                  </span>
                  <span className="text-[10px] opacity-80">
                    Defenders: {atk.defendersCount}
                  </span>
                </div>
                <p className="text-[11px] leading-snug opacity-95">{atk.description}</p>
              </div>
            ))}

            {/* Discovered Threats */}
            {tacticalScan.discoveredThreats.map((disc, idx) => (
              <div
                key={`disc-${idx}`}
                className="rounded-lg border border-violet-400/35 bg-violet-500/12 p-2.5 text-xs text-violet-100"
              >
                <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-violet-300 uppercase">
                  <Eye className="h-3.5 w-3.5" />
                  {disc.kind === 'active_discovered'
                    ? 'Discovered Attack Triggered'
                    : 'Latent Discovered Threat'}
                </div>
                <p className="text-[11px] leading-snug">{disc.description}</p>
              </div>
            ))}

            {/* Incoming Attack Vectors */}
            {tacticalScan.incomingVectors.length > 0 && (
              <div className="rounded-lg border border-orange-400/25 bg-slate-950/55 p-2.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-orange-300 uppercase">
                  <Crosshair className="h-3 w-3" />
                  Incoming Attack Vectors
                </div>
                <ul className="space-y-1">
                  {tacticalScan.incomingVectors.map((vec, idx) => (
                    <li
                      key={`vec-${idx}`}
                      className="flex items-center gap-2 text-[11px] text-slate-200"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-400" />
                      <span>{vec.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {totalThreatCount === 0 &&
              !tacticalScan.inCheck &&
              tacticalScan.incomingVectors.length === 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    No pins, forks, discovered threats, or hanging pieces detected.
                  </span>
                </div>
              )}
          </div>
        </section>

        {/* Section 3: Chronological Move Ledger (Strict Sequential, No Redo) */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              Sequential Move Ledger
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-slate-800/80 px-2 py-0.5 text-[10px] font-medium text-slate-300">
              <Lock className="h-2.5 w-2.5 text-amber-400" />
              Undo Disabled
            </span>
          </div>

          {movePairs.length === 0 ? (
            <p className="text-xs text-slate-400">
              Initial position ready. Move 1 begins chronologically—all moves are final.
            </p>
          ) : (
            <div className="max-h-36 space-y-1 overflow-y-auto pr-1 font-mono text-xs">
              {movePairs.map((pair) => (
                <div
                  key={pair.moveNum}
                  className="grid grid-cols-[2.2rem_1fr_1fr] items-center rounded bg-slate-950/50 px-2 py-1"
                >
                  <span className="text-slate-500">{pair.moveNum}.</span>
                  <span className="text-slate-100">{pair.white?.san ?? ''}</span>
                  <span className="text-slate-300">{pair.black?.san ?? ''}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
