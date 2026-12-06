import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Crown,
  Flag,
  Lock,
  LogOut,
  RotateCcw,
  Shield,
  Sparkles,
  Trophy,
  Undo2,
} from 'lucide-react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { AuthSession } from '../api/client';
import {
  evaluateUserMoveFromPreAnalysis,
  finalizeMoveGradeFromPostEval,
  isTopTierGrade,
  type MoveGradeInfo,
} from '../engine/moveGrading';
import {
  StockfishWorkerClient,
  type EngineAnalysisResult,
} from '../engine/stockfishService';
import { scanTacticalThreats } from '../engine/tacticalAnalyzer';
import type { MoveEffectEvent } from './BoardEffectsLayer';
import { ChessBoard, type PersistentArrow } from './ChessBoard';
import { TacticalSidebar } from './TacticalSidebar';
import { CameraHudWidget } from './CameraHudWidget';
import type { SmokeReactiveTone } from './SmokeBackdrop';

interface ChessWorkspaceProps {
  session: AuthSession;
  onBackToBossDashboard?: () => void;
  onReactiveSmokeTone?: (tone: SmokeReactiveTone) => void;
  onSignOut: () => Promise<void>;
}

const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

function findKingSquare(fen: string, color: Color): Square | null {
  const chess = new Chess(fen);
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const cell = board[r][f];
      if (cell && cell.type === 'k' && cell.color === color) {
        return `${FILES[f]}${8 - r}` as Square;
      }
    }
  }
  return null;
}

export const ChessWorkspace: React.FC<ChessWorkspaceProps> = ({
  session,
  onBackToBossDashboard,
  onReactiveSmokeTone,
  onSignOut,
}) => {
  const [userColor, setUserColor] = useState<Color>('w');
  const [fen, setFen] = useState<string>(INITIAL_FEN);
  const [prevFen, setPrevFen] = useState<string | null>(null);
  const [moveHistory, setMoveHistory] = useState<Move[]>([]);
  const [lastMove, setLastMove] = useState<{
    from: Square;
    to: Square;
    color: Color;
    piece: PieceSymbol;
  } | null>(null);

  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [engineResult, setEngineResult] = useState<EngineAnalysisResult | null>(null);

  // Persistent arrow + target square cursor state (never clears until opponent moves next)
  const [persistentArrow, setPersistentArrow] = useState<
    (PersistentArrow & { forFen: string }) | null
  >(null);

  // User move grading + GPU canvas effects
  const [userMoveGrades, setUserMoveGrades] = useState<MoveGradeInfo[]>([]);
  const [moveEffect, setMoveEffect] = useState<MoveEffectEvent | null>(null);
  const [victoryReason, setVictoryReason] = useState<'checkmate' | 'resignation' | null>(
    null
  );

  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraEnableSignal, setCameraEnableSignal] = useState(0);

  const engineRef = useRef<StockfishWorkerClient | null>(null);
  const effectCounterRef = useRef(0);
  const preMoveAnalysisRef = useRef<EngineAnalysisResult | null>(null);
  const smokeDecayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerSmokeTone = useCallback(
    (tone: SmokeReactiveTone, persist = false) => {
      if (!onReactiveSmokeTone) return;
      if (smokeDecayTimerRef.current) {
        clearTimeout(smokeDecayTimerRef.current);
        smokeDecayTimerRef.current = null;
      }
      onReactiveSmokeTone(tone);
      if (!persist && tone !== 'idle') {
        smokeDecayTimerRef.current = setTimeout(() => {
          onReactiveSmokeTone('idle');
        }, 1600);
      }
    },
    [onReactiveSmokeTone]
  );

  useEffect(() => {
    return () => {
      if (smokeDecayTimerRef.current) clearTimeout(smokeDecayTimerRef.current);
      onReactiveSmokeTone?.('idle');
    };
  }, [onReactiveSmokeTone]);

  // Initialize dedicated Stockfish WASM Web Worker
  useEffect(() => {
    const client = new StockfishWorkerClient();
    engineRef.current = client;
    let disposed = false;

    client
      .init()
      .then(() => {
        if (!disposed) setEngineReady(true);
      })
      .catch((err) => {
        if (!disposed) {
          setEngineError(
            err instanceof Error ? err.message : 'Stockfish worker initialization failed.'
          );
        }
      });

    return () => {
      disposed = true;
      client.dispose();
      engineRef.current = null;
    };
  }, []);

  // Automatically trigger 3500+ Elo Stockfish analysis on every position change
  useEffect(() => {
    const client = engineRef.current;
    if (!client) return;
    let active = true;

    void client
      .analyzePosition(fen, userColor, (snapshot) => {
        if (!active) return;
        setEngineResult(snapshot);
        if (snapshot.turn === userColor && snapshot.bestMove) {
          preMoveAnalysisRef.current = snapshot;
        }
      })
      .catch((err) => {
        if (active) {
          setEngineError(
            err instanceof Error ? err.message : 'Engine analysis error.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, [fen, userColor]);

  // Keep persistent arrow & target cursor locked until opponent makes their next move
  useEffect(() => {
    if (!engineResult || engineResult.fen !== fen) return;
    if (engineResult.turn === userColor && engineResult.bestMove) {
      setPersistentArrow({
        from: engineResult.bestMove.from,
        to: engineResult.bestMove.to,
        san: engineResult.bestMove.san,
        phase: 'active',
        forFen: fen,
      });
    }
  }, [engineResult, fen, userColor]);

  // Refine pending move grade once post-move Stockfish evaluation finishes
  useEffect(() => {
    if (!engineResult || engineResult.isSearching || engineResult.fen !== fen) return;
    setUserMoveGrades((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (last.finalized) return prev;

      const updated = finalizeMoveGradeFromPostEval(
        last,
        engineResult.evalCpForUser,
        engineResult.mateInForUser
      );
      if (updated === last) return prev;

      if (isTopTierGrade(updated.grade)) {
        effectCounterRef.current++;
        setMoveEffect({
          id: effectCounterRef.current,
          piece: updated.piece,
          color: userColor,
          from: updated.from,
          to: updated.to,
          grade: updated.grade,
        });
        if (!victoryReason) {
          triggerSmokeTone('great');
        }
      }

      return [...prev.slice(0, -1), updated];
    });
  }, [engineResult, fen, triggerSmokeTone, userColor, victoryReason]);

  // Execute chronological sequential move (strictly NO undo/redo/takeback)
  const applySequentialMove = useCallback(
    (from: Square, to: Square, promotion?: PieceSymbol): boolean => {
      if (victoryReason) return false;
      try {
        const chess = new Chess(fen);
        const move = chess.move({ from, to, promotion });
        const nextFen = chess.fen();
        const isUserMove = move.color === userColor;
        const userDeliveredMate = isUserMove && chess.isCheckmate();

        if (isUserMove) {
          // Lock the current directional arrow & cursor in "Awaiting Opponent's Next Move" state
          setPersistentArrow((prev) =>
            prev
              ? { ...prev, phase: 'locked' }
              : {
                  from: move.from,
                  to: move.to,
                  san: move.san,
                  phase: 'locked',
                  forFen: fen,
                }
          );

          // Evaluate move against pre-move Stockfish MultiPV lines
          const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
          const movedPiece = move.promotion ?? move.piece;
          const preAnalysis =
            preMoveAnalysisRef.current?.fen === fen ? preMoveAnalysisRef.current : null;
          const gradeInfo = evaluateUserMoveFromPreAnalysis({
            moveNumber: Math.floor(moveHistory.length / 2) + 1,
            piece: movedPiece,
            uci,
            san: move.san,
            from: move.from,
            to: move.to,
            preAnalysis,
            isCheckmate: userDeliveredMate,
          });

          setUserMoveGrades((prev) => [...prev, gradeInfo]);
          effectCounterRef.current++;
          setMoveEffect({
            id: effectCounterRef.current,
            piece: movedPiece,
            color: move.color,
            from: move.from,
            to: move.to,
            grade: gradeInfo.grade,
          });

          if (userDeliveredMate) {
            setVictoryReason('checkmate');
            triggerSmokeTone('victory', true);
          } else {
            triggerSmokeTone(isTopTierGrade(gradeInfo.grade) ? 'great' : 'move');
          }
        }

        setPrevFen(fen);
        setFen(nextFen);
        setMoveHistory((prev) => [...prev, move]);
        setLastMove({
          from: move.from,
          to: move.to,
          color: move.color,
          piece: move.piece,
        });
        return true;
      } catch {
        return false;
      }
    },
    [fen, moveHistory.length, triggerSmokeTone, userColor, victoryReason]
  );

  function startNewMatch(nextColor: Color): void {
    setUserColor(nextColor);
    setFen(INITIAL_FEN);
    setPrevFen(null);
    setMoveHistory([]);
    setLastMove(null);
    setPersistentArrow(null);
    setUserMoveGrades([]);
    setMoveEffect(null);
    setVictoryReason(null);
    preMoveAnalysisRef.current = null;
    triggerSmokeTone('idle', true);
  }

  function handleClaimResignationWin(): void {
    setVictoryReason('resignation');
    triggerSmokeTone('victory', true);
  }

  const chess = useMemo(() => new Chess(fen), [fen]);
  const currentTurn = chess.turn();
  const matchInProgress = moveHistory.length > 0;

  // Deterministic chess.js Tactical Pin, Fork, Attack & Discovered Threat Scanner
  const tacticalScan = useMemo(
    () =>
      scanTacticalThreats(fen, userColor, {
        prevFen,
        lastMove,
        engineThreatMove: engineResult?.opponentThreatMove ?? null,
      }),
    [engineResult?.opponentThreatMove, fen, lastMove, prevFen, userColor]
  );

  const threatArrow =
    currentTurn === userColor && engineResult?.opponentThreatMove
      ? {
          from: engineResult.opponentThreatMove.from,
          to: engineResult.opponentThreatMove.to,
        }
      : null;

  const latestMoveGrade =
    userMoveGrades.length > 0 ? userMoveGrades[userMoveGrades.length - 1] : null;

  const greatOrBestCount = useMemo(
    () => userMoveGrades.filter((g) => isTopTierGrade(g.grade)).length,
    [userMoveGrades]
  );

  const victoryHighlight = useMemo(() => {
    if (!victoryReason) return null;
    return {
      userKingSquare: findKingSquare(fen, userColor),
      matingPieceSquare:
        victoryReason === 'checkmate' && lastMove?.color === userColor
          ? lastMove.to
          : null,
    };
  }, [fen, lastMove, userColor, victoryReason]);

  const totalFullMoves = Math.ceil(moveHistory.length / 2);

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Command Bar */}
      <header className="border-b border-white/10 bg-slate-950/60 px-4 py-2.5 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/35 bg-emerald-500/15 text-emerald-300">
                <Shield className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold tracking-tight text-white">
                O.R.I.O.N. Chess Vision
              </span>
            </div>

            {session.role === 'boss' ? (
              <div className="flex items-center gap-2 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-200">
                <Crown className="h-3.5 w-3.5" />
                Welcome Boss
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-3 py-1 text-xs text-slate-200">
                <span className="font-semibold text-white">{session.username}</span>
                <span className="font-mono text-[11px] text-cyan-300">
                  {session.uniqueId}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Play As White / Black Selector */}
            <div className="flex items-center rounded-xl border border-white/12 bg-slate-900/75 p-0.5 text-xs">
              <button
                type="button"
                disabled={matchInProgress}
                onClick={() => startNewMatch('w')}
                title={
                  matchInProgress
                    ? 'Start a New Match to switch sides'
                    : 'Play as White (Bottom)'
                }
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  userColor === 'w'
                    ? 'bg-[#EEEED2] text-slate-950 shadow'
                    : 'text-slate-300 hover:text-white disabled:opacity-45'
                }`}
              >
                Play White
              </button>
              <button
                type="button"
                disabled={matchInProgress}
                onClick={() => startNewMatch('b')}
                title={
                  matchInProgress
                    ? 'Start a New Match to switch sides'
                    : 'Play as Black (Bottom)'
                }
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  userColor === 'b'
                    ? 'bg-slate-700 text-white ring-1 ring-white/30'
                    : 'text-slate-300 hover:text-white disabled:opacity-45'
                }`}
              >
                Play Black
              </button>
            </div>

            {/* Explicitly Disabled Undo/Takeback Indicator */}
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Strict sequential mode: Undo / Redo / Takebacks are permanently disabled during active matches."
              className="inline-flex cursor-not-allowed items-center gap-1 rounded-xl border border-white/10 bg-slate-900/50 px-2.5 py-1.5 text-xs text-slate-500 opacity-65"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <Lock className="h-3 w-3 text-amber-400/80" />
              No Redo
            </button>

            {matchInProgress && !victoryReason && !chess.isGameOver() && (
              <button
                type="button"
                onClick={handleClaimResignationWin}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
                title="Trigger victory state if your opponent resigned"
              >
                <Flag className="h-3.5 w-3.5" />
                Opponent Resigned
              </button>
            )}

            <button
              type="button"
              onClick={() => startNewMatch(userColor)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/10"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              New Match
            </button>

            {/* Prominent Enable Camera Button */}
            <button
              type="button"
              onClick={() => setCameraEnableSignal((c) => c + 1)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold shadow transition ${
                isCameraActive
                  ? 'border border-cyan-400/45 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                  : 'bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 hover:brightness-110'
              }`}
            >
              {isCameraActive ? (
                <>
                  <Camera className="h-3.5 w-3.5" />
                  Recalibrate Camera
                </>
              ) : (
                <>
                  <CameraOff className="h-3.5 w-3.5" />
                  Enable Camera
                </>
              )}
            </button>

            {onBackToBossDashboard && (
              <button
                type="button"
                onClick={onBackToBossDashboard}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
              >
                <Crown className="h-3.5 w-3.5" />
                Boss Dashboard
              </button>
            )}

            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Main 70% / 30% Split Screen Workspace */}
      <main className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col gap-4 p-4 lg:flex-row">
        {/* 7/10 (70%) Primary Chessboard Stage */}
        <section className="glass-panel relative flex w-full flex-col justify-between overflow-hidden rounded-2xl p-4 lg:w-[70%]">
          {/* Opponent Top Strip (Always Upside) */}
          <div className="relative z-10 mx-auto mb-2.5 flex w-full max-w-[min(74vh,680px)] items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <span
                className={`h-3 w-3 rounded-sm border border-white/25 ${
                  userColor === 'w' ? 'bg-[#262421]' : 'bg-[#f8f8f5]'
                }`}
              />
              <span className="text-xs font-semibold text-slate-200">
                Opponent ({userColor === 'w' ? 'Black' : 'White'} • Top)
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-4 rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" />
                Best Move
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-4 rounded-full bg-gradient-to-r from-orange-400 to-rose-500" />
                Opponent Threat
              </span>
            </div>
          </div>

          {/* Centered Classic Chess.com Board + Behind-Board Canvas Effects */}
          <div className="relative flex flex-1 items-center justify-center">
            <ChessBoard
              fen={fen}
              userColor={userColor}
              lastMove={lastMove}
              persistentArrow={persistentArrow}
              threatArrow={threatArrow}
              moveEffect={moveEffect}
              moveGradeBadge={latestMoveGrade}
              victoryHighlight={victoryHighlight}
              disabled={Boolean(victoryReason)}
              onMove={applySequentialMove}
            />

            {/* Full-Board Glassmorphic Victory Celebration Banner */}
            {victoryReason && (
              <div className="pointer-events-auto absolute inset-x-4 bottom-4 z-40 mx-auto max-w-lg">
                <div className="glass-panel rounded-3xl border border-amber-300/50 bg-slate-950/82 p-5 text-center shadow-[0_0_50px_rgba(251,191,36,0.3)] backdrop-blur-xl">
                  <div className="mx-auto mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-300/60 bg-gradient-to-br from-amber-400/30 via-emerald-500/25 to-cyan-400/25 text-amber-200 shadow-lg">
                    <Trophy className="h-6 w-6" />
                  </div>
                  <h2 className="bg-gradient-to-r from-amber-200 via-emerald-200 to-cyan-200 bg-clip-text text-xl font-extrabold tracking-wide text-transparent">
                    {victoryReason === 'checkmate'
                      ? 'CHECKMATE — VICTORY'
                      : 'VICTORY — OPPONENT RESIGNED'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-300">
                    Clinical finish with Stockfish 19 tactical precision.
                  </p>

                  <div className="mt-4 grid grid-cols-2 gap-3 text-left">
                    <div className="glass-subcard rounded-xl px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Total Moves Played
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-bold text-white tabular-nums">
                        {totalFullMoves} ({moveHistory.length} ply)
                      </div>
                    </div>
                    <div className="glass-subcard rounded-xl px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Great / Best Moves
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-lg font-bold text-emerald-300 tabular-nums">
                        <Sparkles className="h-4 w-4 text-amber-300" />
                        {greatOrBestCount}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => startNewMatch(userColor)}
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-emerald-400 to-cyan-400 px-5 py-2.5 text-xs font-extrabold tracking-wide text-slate-950 shadow-lg transition hover:brightness-110"
                  >
                    <RotateCcw className="h-4 w-4" />
                    New Match
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* User Bottom Strip (Always Downside) */}
          <div className="relative z-10 mx-auto mt-2.5 flex w-full max-w-[min(74vh,680px)] items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <span
                className={`h-3 w-3 rounded-sm border border-white/25 ${
                  userColor === 'w' ? 'bg-[#f8f8f5]' : 'bg-[#262421]'
                }`}
              />
              <span className="text-xs font-semibold text-white">
                You ({userColor === 'w' ? 'White' : 'Black'} • Bottom)
              </span>
              <span className="rounded bg-white/8 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                Material:{' '}
                {tacticalScan.materialBalance > 0
                  ? `+${tacticalScan.materialBalance}`
                  : tacticalScan.materialBalance}
              </span>
            </div>

            <span className="font-mono text-[11px] text-slate-400">
              Ply {moveHistory.length} •{' '}
              {currentTurn === 'w' ? 'White to move' : 'Black to move'}
            </span>
          </div>
        </section>

        {/* Mobile/Tablet (< 1024px) Docked Live Vision Card; Desktop (>= 1024px) Corner HUD */}
        <CameraHudWidget
          fen={fen}
          userColor={userColor}
          isCameraActive={isCameraActive}
          onCameraActiveChange={setIsCameraActive}
          onDetectedMove={applySequentialMove}
          enableSignal={cameraEnableSignal}
        />

        {/* 3/10 (30%) Tactical Intelligence Sidebar */}
        <div className="w-full lg:h-[calc(100vh-5.75rem)] lg:w-[30%]">
          <TacticalSidebar
            userColor={userColor}
            turn={currentTurn}
            moveHistory={moveHistory}
            engineResult={engineResult}
            persistentArrow={persistentArrow}
            latestMoveGrade={latestMoveGrade}
            greatOrBestCount={greatOrBestCount}
            tacticalScan={tacticalScan}
            engineReady={engineReady}
            engineError={engineError}
          />
        </div>
      </main>
    </div>
  );
};
