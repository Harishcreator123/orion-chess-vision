import React from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  Brain,
  CheckCircle2,
  Cpu,
  Crosshair,
  Eye,
  Flag,
  Redo2,
  ShieldAlert,
  Sparkles,
  Swords,
  Undo2,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import type { Color, Move } from 'chess.js';
import type { MoveGradeInfo } from '../engine/moveGrading';
import type {
  GameVariant,
  RacingKingsGameStatus,
  RacingKingsMove,
} from '../engine/racingKingsRules';
import type {
  EngineAnalysisResult,
  EngineBestMove,
  EnginePlaystyleMode,
} from '../engine/stockfishService';
import type { TacticalScanResult } from '../engine/tacticalAnalyzer';
import { formatEvalLabel } from '../engine/uciParser';
import { formatChessMoveForSpeech } from '../utils/voiceAnnouncer';

export interface MatchOutcome {
  kind: RacingKingsGameStatus | 'checkmate' | 'resignation' | 'draw';
  winner: Color | null;
  isDraw: boolean;
}

interface TacticalSidebarProps {
  gameMode: GameVariant;
  userColor: Color;
  turn: Color;
  fullTimelineMoves: Array<Move | RacingKingsMove>;
  activePly: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onJumpToPly: (ply: number) => void;
  engineResult: EngineAnalysisResult | null;
  activeBestMove: EngineBestMove | null;
  playstyleMode: EnginePlaystyleMode;
  onTogglePlaystyle: () => void;
  latestMoveGrade: MoveGradeInfo | null;
  greatOrBestCount: number;
  tacticalScan: TacticalScanResult;
  engineReady: boolean;
  engineError: string | null;
  matchOutcome?: MatchOutcome | null;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  onReplayVoice: () => void;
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

function formatVariantEvalLabel(
  cp: number | null,
  mateIn: number | null,
  isRacingKings: boolean
): string {
  if (!isRacingKings) return formatEvalLabel(cp, mateIn);
  if (mateIn !== null) {
    if (mateIn === 0) {
      return (cp ?? 0) >= 0 ? '+WIN' : '-LOSS';
    }
    const moves = Math.max(1, Math.ceil(Math.abs(mateIn) / 2));
    return mateIn > 0 ? `+W${moves}` : `-L${moves}`;
  }
  return formatEvalLabel(cp, null);
}

export const TacticalSidebar: React.FC<TacticalSidebarProps> = ({
  gameMode,
  userColor,
  turn,
  fullTimelineMoves,
  activePly,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onJumpToPly,
  engineResult,
  activeBestMove,
  playstyleMode,
  onTogglePlaystyle,
  latestMoveGrade,
  greatOrBestCount,
  tacticalScan,
  engineReady,
  engineError,
  matchOutcome,
  voiceEnabled,
  onToggleVoice,
  onReplayVoice,
}) => {
  const isRacingKings = gameMode === 'racing_kings';
  const isUserTurn = turn === userColor;
  const userSideLabel = userColor === 'w' ? 'White' : 'Black';
  const opponentSideLabel = userColor === 'w' ? 'Black' : 'White';
  const isDeepSearching = isUserTurn && Boolean(engineResult?.isSearching);

  const evalLabel =
    engineResult && !engineResult.isSearching
      ? formatVariantEvalLabel(
          engineResult.evalCpForUser,
          engineResult.mateInForUser,
          isRacingKings
        )
      : isDeepSearching
        ? '…'
        : '0.00';

  const barPct =
    engineResult && !engineResult.isSearching
      ? evalToBarPercent(engineResult.evalCpForUser, engineResult.mateInForUser)
      : 50;

  const raceTel = tacticalScan.raceTelemetry;
  const blockedRankCount = raceTel
    ? raceTel.blockedRank8Squares.length + raceTel.blockedRank7Squares.length
    : 0;

  const totalThreatCount =
    tacticalScan.pins.length +
    tacticalScan.forks.length +
    tacticalScan.directAttacks.length +
    tacticalScan.discoveredThreats.length;

  const movePairs: Array<{
    moveNum: number;
    white?: { move: Move | RacingKingsMove; ply: number };
    black?: { move: Move | RacingKingsMove; ply: number };
  }> = [];
  for (let i = 0; i < fullTimelineMoves.length; i += 2) {
    movePairs.push({
      moveNum: i / 2 + 1,
      white: fullTimelineMoves[i] ? { move: fullTimelineMoves[i], ply: i + 1 } : undefined,
      black: fullTimelineMoves[i + 1]
        ? { move: fullTimelineMoves[i + 1], ply: i + 2 }
        : undefined,
    });
  }

  const budgetDivisor = isRacingKings ? 900 : 1400;
  const analysisPct = engineResult?.isSearching
    ? Math.min(96, Math.max(10, Math.round((engineResult.elapsedMs / budgetDivisor) * 100)))
    : 100;

  const totalAlerts = isRacingKings
    ? Math.max(totalThreatCount, tacticalScan.enemyAttackArrows.length, blockedRankCount)
    : Math.max(totalThreatCount, tacticalScan.enemyAttackArrows.length);

  return (
    <aside className="glass-panel flex h-full flex-col overflow-hidden rounded-2xl">
      {/* Header: Engine Telemetry & Turn Status */}
      <div className="border-b border-white/10 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-lg border ${
                isRacingKings
                  ? 'border-amber-400/35 bg-amber-500/15 text-amber-300'
                  : 'border-emerald-400/30 bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {isRacingKings ? <Flag className="h-4 w-4" /> : <Cpu className="h-4 w-4" />}
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-white">
                {isRacingKings ? 'Racing Kings Intelligence' : 'Tactical Intelligence'}
              </h2>
              <p className="text-[11px] text-slate-400">
                {isRacingKings
                  ? 'Alpha-Beta + Zobrist + BFS • ≤1.2s Blitz'
                  : 'Stockfish 19 WASM • MultiPV 4 • 1.4s Blitz'}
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
              {isRacingKings
                ? 'Race Advantage (Your Side)'
                : 'Position Evaluation (Your Side)'}
            </span>
            <div className="flex items-center gap-2 tabular-nums">
              {engineResult && (
                <span className="text-slate-400">
                  D{engineResult.depth} • {(engineResult.elapsedMs / 1000).toFixed(2)}s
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

        {/* Racing Kings BFS King-Path & Rank 8 Equalizer Status */}
        {isRacingKings && raceTel && (
          <div className="mt-2.5 space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <div className="flex items-center justify-between rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1">
                <span className="text-slate-300">Your King Path</span>
                <span className="font-mono font-bold text-emerald-300 tabular-nums">
                  {raceTel.userSafeSteps >= 99
                    ? 'Blocked'
                    : `${raceTel.userSafeSteps} step${raceTel.userSafeSteps === 1 ? '' : 's'}`}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-amber-400/20 bg-amber-500/10 px-2.5 py-1">
                <span className="text-slate-300">Opp King Path</span>
                <span className="font-mono font-bold text-amber-300 tabular-nums">
                  {raceTel.opponentSafeSteps >= 99
                    ? 'Blocked'
                    : `${raceTel.opponentSafeSteps} step${raceTel.opponentSafeSteps === 1 ? '' : 's'}`}
                </span>
              </div>
            </div>

            {raceTel.whiteOnEighth && !matchOutcome && (
              <div className="rounded-lg border border-amber-400/50 bg-amber-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100">
                {userColor === 'b'
                  ? 'White reached Rank 8! Play a Rank 8 King move now to force the Equalizer Draw.'
                  : 'White is on Rank 8 — awaiting Black’s Equalizer attempt.'}
              </div>
            )}
          </div>
        )}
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

        {/* Section 1: Best Move & Purpose (User Side Only) */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-emerald-300 uppercase">
              <Sparkles className="h-3.5 w-3.5" />
              {isUserTurn
                ? `Best Move (${userSideLabel})`
                : `Awaiting Opponent (${opponentSideLabel}) Move...`}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleVoice}
                title={voiceEnabled ? 'Mute voice callouts' : 'Enable bold voice callouts'}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  voiceEnabled
                    ? 'border-cyan-400/45 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                    : 'border-white/15 bg-slate-800/80 text-slate-400 hover:text-slate-200'
                }`}
              >
                {voiceEnabled ? (
                  <>
                    <Volume2 className="h-3 w-3 text-cyan-300" />
                    Voice ON
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3 w-3" />
                    Voice OFF
                  </>
                )}
              </button>

              {isUserTurn && !matchOutcome && (
                <button
                  type="button"
                  disabled={!activeBestMove}
                  onClick={onReplayVoice}
                  title="Replay spoken move command"
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Volume2 className="h-3 w-3" />
                  Replay
                </button>
              )}

              <button
                type="button"
                onClick={onTogglePlaystyle}
                title={
                  isRacingKings
                    ? 'Toggle between early-ply variety (plies 1-8) and strict PV #1 sprint'
                    : 'Toggle between Expert Humanized (Anti-Pattern) multi-PV selector and Pure 3500+ Engine PV #1'
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  playstyleMode === 'humanized'
                    ? 'border-violet-400/45 bg-violet-500/20 text-violet-200 hover:bg-violet-500/30'
                    : 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                }`}
              >
                {playstyleMode === 'humanized' ? (
                  <>
                    <Brain className="h-3 w-3 text-cyan-300" />
                    {isRacingKings ? 'Blitz + Early Variety' : 'Expert Humanized (Anti-Pattern)'}
                  </>
                ) : (
                  <>
                    <Cpu className="h-3 w-3 text-emerald-300" />
                    {isRacingKings ? 'Pure Race PV #1' : 'Pure 3500+ Engine'}
                  </>
                )}
              </button>
            </div>
          </div>

          {matchOutcome ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-200">
              {matchOutcome.kind === 'equalizer_draw'
                ? 'Equalizer Draw — both Kings reached Rank 8. Start a New Match or Undo.'
                : matchOutcome.kind === 'white_win'
                  ? 'White reached the 8th Rank finish line first. Start a New Match or Undo.'
                  : matchOutcome.kind === 'black_win'
                    ? 'Black reached the 8th Rank finish line first. Start a New Match or Undo.'
                    : matchOutcome.kind === 'checkmate'
                      ? 'Checkmate on board. Start a new match or Undo to continue.'
                      : matchOutcome.kind === 'resignation'
                        ? 'Opponent resigned. Start a New Match or Undo.'
                        : 'Game drawn. Start a New Match or Undo to continue.'}
            </div>
          ) : !isUserTurn ? (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-3 text-xs text-amber-100">
                <div className="font-semibold text-amber-200">
                  Awaiting Opponent ({opponentSideLabel}) Move...
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                  {isRacingKings
                    ? `Move arrows and voice callouts are strictly locked to ${userSideLabel} only. Active opponent attacks and blocked Rank 7/8 squares are shown in red while waiting for ${opponentSideLabel}.`
                    : `Move arrows and voice callouts are strictly locked to ${userSideLabel} only. Stockfish 19 (1.4s blitz) runs only once ${opponentSideLabel} moves.`}
                </p>
              </div>
            </div>
          ) : !engineReady && !engineResult ? (
            <p className="text-xs text-slate-400">
              {isRacingKings
                ? 'Initializing Racing Kings Alpha-Beta Worker…'
                : 'Initializing Stockfish 19 NNUE Web Worker…'}
            </p>
          ) : tacticalScan.isCheckmate ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-200">
              Checkmate on board. Start a new match or Undo to continue.
            </div>
          ) : tacticalScan.isStalemate || tacticalScan.isDraw ? (
            <div className="rounded-lg border border-slate-500/30 bg-slate-700/20 p-2.5 text-xs font-medium text-slate-200">
              Game drawn ({tacticalScan.isStalemate ? 'Stalemate' : 'Draw rule'}).
            </div>
          ) : isDeepSearching ? (
            <div className="space-y-2.5 rounded-lg border border-cyan-400/30 bg-slate-950/65 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-200">
                  <Activity className="h-3.5 w-3.5 animate-pulse text-emerald-300" />
                  {isRacingKings ? 'Blitz Race Search Running...' : 'Deep Analysis Running...'}
                </span>
                <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                  D{engineResult?.depth ?? 0} •{' '}
                  {((engineResult?.elapsedMs ?? 0) / 1000).toFixed(2)}s
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-violet-400 transition-all duration-150"
                  style={{ width: `${analysisPct}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400">
                {isRacingKings
                  ? '900ms blitz search / 1.2s hard cap. Locking 1 emerald/cyan arrow & voice callout…'
                  : '1.4s blitz MultiPV 4 evaluation (1.7s cap). Locking 1 optimal arrow & voice callout…'}
              </p>
            </div>
          ) : isUserTurn && activeBestMove ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3 py-2">
                <div>
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-xl font-bold text-white">
                      {activeBestMove.san}
                    </span>
                    <span className="font-mono text-xs text-emerald-300">
                      {activeBestMove.from} → {activeBestMove.to}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] font-medium text-cyan-200/85">
                    Callout: &ldquo;
                    {formatChessMoveForSpeech(activeBestMove.san, { variant: gameMode })}
                    &rdquo;
                  </div>
                </div>
                <span className="rounded-md bg-emerald-400/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-200 uppercase">
                  {activeBestMove.chosenMultiPv && activeBestMove.chosenMultiPv > 1
                    ? `PV #${activeBestMove.chosenMultiPv}`
                    : 'Locked'}
                </span>
              </div>

              {activeBestMove.rationale && (
                <div className="rounded-md border border-white/10 bg-slate-950/45 px-2.5 py-1.5 text-[11px] text-cyan-200/90">
                  {activeBestMove.rationale}
                </div>
              )}

              <ul className="space-y-1.5">
                {activeBestMove.purposes.map((reason, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 text-xs leading-relaxed text-slate-200"
                  >
                    <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>

              {engineResult && engineResult.pvLines.length > 0 && (
                <div className="space-y-1 border-t border-white/10 pt-2">
                  <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                    {isRacingKings ? 'Top Racing Kings Lines' : 'MultiPV 4 Engine Lines'}
                  </div>
                  {engineResult.pvLines.map((pv) => {
                    const isSelectedLine =
                      activeBestMove.chosenMultiPv === pv.multipv ||
                      (!activeBestMove.chosenMultiPv && pv.multipv === 1);
                    return (
                      <div
                        key={pv.multipv}
                        className={`flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px] ${
                          isSelectedLine
                            ? 'border border-cyan-400/35 bg-cyan-500/12'
                            : 'bg-slate-950/55'
                        }`}
                      >
                        <span className="truncate font-mono text-slate-300">
                          <span className="mr-1.5 text-slate-500">#{pv.multipv}</span>
                          {pv.sanLine.join(' ')}
                        </span>
                        <span className="shrink-0 font-mono font-semibold text-cyan-300 tabular-nums">
                          {formatVariantEvalLabel(
                            pv.evalCpForUser,
                            pv.mateInForUser,
                            isRacingKings
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">Calculating optimal continuation…</p>
          )}
        </section>

        {/* Section 2: Opponent Threat & Red Attack / Rank 7-8 Blockade Scanner */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-red-300 uppercase">
              <ShieldAlert className="h-3.5 w-3.5 text-[#EF4444]" />
              {isRacingKings ? 'Enemy Attacks & Rank 7/8 Blocks' : 'Enemy Attacks & Pins'}
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                totalAlerts > 0 || tacticalScan.inCheck
                  ? 'bg-red-500/20 text-red-300 ring-1 ring-red-500/40'
                  : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {tacticalScan.inCheck
                ? 'CHECK!'
                : totalAlerts > 0
                  ? `${totalAlerts} Alert${totalAlerts === 1 ? '' : 's'}`
                  : 'Clear'}
            </span>
          </div>

          <div className="space-y-2">
            {/* Blocked Rank 7 & 8 Finish Line Control (Racing Kings) */}
            {isRacingKings && raceTel && (
              <div className="rounded-lg border border-red-500/35 bg-red-950/30 p-2.5 text-[11px]">
                <div className="flex items-center justify-between font-semibold text-red-200">
                  <span>Rank 8 Finish Access</span>
                  <span className="font-mono text-[10px] text-emerald-300">
                    Open:{' '}
                    {raceTel.openRank8Squares.length > 0
                      ? raceTel.openRank8Squares.join(', ')
                      : 'None'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
                  <span className="text-red-300">
                    Blocked Rank 8 ({raceTel.blockedRank8Squares.length}):
                  </span>
                  <span className="font-mono text-red-100">
                    {raceTel.blockedRank8Squares.length > 0
                      ? raceTel.blockedRank8Squares.join(', ')
                      : 'None'}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-1 text-[10px]">
                  <span className="text-rose-300">
                    Blocked Rank 7 ({raceTel.blockedRank7Squares.length}):
                  </span>
                  <span className="font-mono text-rose-100">
                    {raceTel.blockedRank7Squares.length > 0
                      ? raceTel.blockedRank7Squares.join(', ')
                      : 'None'}
                  </span>
                </div>
              </div>
            )}

            {tacticalScan.inCheck && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/60 bg-red-500/20 p-2.5 text-xs text-red-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                <div>
                  <div className="font-semibold">King Under Direct Check!</div>
                  <div className="text-[11px] text-red-200">
                    Resolve the check immediately before executing any other plan.
                  </div>
                </div>
              </div>
            )}

            {/* Pins */}
            {tacticalScan.pins.map((pin, idx) => (
              <div
                key={`pin-${idx}`}
                className={`rounded-lg border p-2.5 text-xs ${
                  pin.kind === 'absolute'
                    ? 'border-red-500/50 bg-red-500/15 text-red-100'
                    : 'border-rose-500/40 bg-rose-500/12 text-rose-100'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold tracking-wide text-red-300 uppercase">
                    {pin.kind === 'absolute'
                      ? isRacingKings
                        ? 'Movement Lock (King)'
                        : 'Absolute Pin (King)'
                      : 'Relative Pin'}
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
                className="rounded-lg border border-red-500/50 bg-red-500/15 p-2.5 text-xs text-red-100"
              >
                <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold tracking-wide text-red-300 uppercase">
                  <Swords className="h-3.5 w-3.5" />
                  Double Attack / Fork ({fork.forkerSquare})
                </div>
                <p className="text-[11px] leading-snug">{fork.description}</p>
              </div>
            ))}

            {/* All Attacked User Pieces */}
            {tacticalScan.directAttacks.map((atk, idx) => (
              <div
                key={`atk-${idx}`}
                className={`rounded-lg border p-2.5 text-xs ${
                  atk.severity === 'critical'
                    ? 'border-red-500/55 bg-red-500/18 text-red-100'
                    : atk.severity === 'high'
                      ? 'border-rose-500/45 bg-rose-500/12 text-rose-100'
                      : 'border-red-400/30 bg-red-950/35 text-red-100'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold tracking-wide text-red-300 uppercase">
                    Attacked: {atk.targetSquare}
                    {atk.defendersCount === 0 && atk.targetPiece !== 'k' ? ' • HANGING' : ''}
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

            {/* All Incoming Attack Vectors */}
            {tacticalScan.incomingVectors.length > 0 && (
              <div className="rounded-lg border border-red-500/35 bg-slate-950/60 p-2.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-red-300 uppercase">
                  <Crosshair className="h-3 w-3 text-[#EF4444]" />
                  All Active Attack Vectors ({tacticalScan.incomingVectors.length})
                </div>
                <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
                  {tacticalScan.incomingVectors.map((vec, idx) => (
                    <li
                      key={`vec-${idx}`}
                      className="flex items-center gap-2 text-[11px] text-slate-200"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#EF4444]" />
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
                    No active enemy attacks, pins, forks, or hanging pieces detected.
                  </span>
                </div>
              )}
          </div>
        </section>

        {/* Section 3: Interactive PGN Move Ledger (Undo / Redo / Jump to Any Move) */}
        <section className="glass-subcard rounded-xl p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              PGN Move History
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                title="Undo (Ctrl+Z)"
                className="inline-flex items-center gap-1 rounded bg-white/8 px-2 py-0.5 text-[10px] font-semibold text-slate-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Undo2 className="h-3 w-3" />
                Undo
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                title="Redo (Ctrl+Y)"
                className="inline-flex items-center gap-1 rounded bg-white/8 px-2 py-0.5 text-[10px] font-semibold text-slate-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Redo2 className="h-3 w-3" />
                Redo
              </button>
            </div>
          </div>

          {movePairs.length === 0 ? (
            <p className="text-xs text-slate-400">
              Initial position ready. Play a move or use Undo / Redo anytime.
            </p>
          ) : (
            <div className="max-h-40 space-y-1 overflow-y-auto pr-1 font-mono text-xs">
              <button
                type="button"
                onClick={() => onJumpToPly(0)}
                className={`w-full rounded px-2 py-0.5 text-left text-[10px] transition ${
                  activePly === 0
                    ? 'bg-emerald-500/20 font-semibold text-emerald-200'
                    : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                0. Start Position
              </button>
              {movePairs.map((pair) => (
                <div
                  key={pair.moveNum}
                  className="grid grid-cols-[2.2rem_1fr_1fr] items-center gap-1 rounded bg-slate-950/50 px-1.5 py-0.5"
                >
                  <span className="pl-1 text-slate-500">{pair.moveNum}.</span>
                  {pair.white ? (
                    <button
                      type="button"
                      onClick={() => onJumpToPly(pair.white!.ply)}
                      className={`rounded px-1.5 py-0.5 text-left transition ${
                        activePly === pair.white.ply
                          ? 'bg-cyan-500/25 font-bold text-cyan-200 ring-1 ring-cyan-400/40'
                          : pair.white.ply > activePly
                            ? 'text-slate-500 italic hover:bg-white/5 hover:text-slate-300'
                            : 'text-slate-100 hover:bg-white/10'
                      }`}
                    >
                      {pair.white.move.san}
                    </button>
                  ) : (
                    <span />
                  )}
                  {pair.black ? (
                    <button
                      type="button"
                      onClick={() => onJumpToPly(pair.black!.ply)}
                      className={`rounded px-1.5 py-0.5 text-left transition ${
                        activePly === pair.black.ply
                          ? 'bg-cyan-500/25 font-bold text-cyan-200 ring-1 ring-cyan-400/40'
                          : pair.black.ply > activePly
                            ? 'text-slate-500 italic hover:bg-white/5 hover:text-slate-300'
                            : 'text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {pair.black.move.san}
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
