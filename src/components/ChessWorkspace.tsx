import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crown,
  Flag,
  LogOut,
  Redo2,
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
  type EnginePlaystyleMode,
} from '../engine/stockfishService';
import { scanTacticalThreats } from '../engine/tacticalAnalyzer';
import type { MoveEffectEvent } from './BoardEffectsLayer';
import { ChessBoard, type PersistentArrow } from './ChessBoard';
import { TacticalSidebar } from './TacticalSidebar';
import type { SmokeReactiveTone } from './SmokeBackdrop';

interface ChessWorkspaceProps {
  session: AuthSession;
  onBackToBossDashboard?: () => void;
  onReactiveSmokeTone?: (tone: SmokeReactiveTone) => void;
  onSignOut: () => Promise<void>;
}

interface HistorySnapshot {
  fen: string;
  move: Move | null;
  grade: MoveGradeInfo | null;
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
  const [fenHistory, setFenHistory] = useState<HistorySnapshot[]>([
    { fen: INITIAL_FEN, move: null, grade: null },
  ]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);

  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [engineResult, setEngineResult] = useState<EngineAnalysisResult | null>(null);
  const [playstyleMode, setPlaystyleMode] = useState<EnginePlaystyleMode>('humanized');

  // Single locked recommendation arrow + target square cursor
  const [persistentArrow, setPersistentArrow] = useState<
    (PersistentArrow & { forFen: string }) | null
  >(null);

  const [moveEffect, setMoveEffect] = useState<MoveEffectEvent | null>(null);
  const [victoryReason, setVictoryReason] = useState<'checkmate' | 'resignation' | null>(
    null
  );

  const engineRef = useRef<StockfishWorkerClient | null>(null);
  const effectCounterRef = useRef(0);
  const preMoveAnalysisRef = useRef<EngineAnalysisResult | null>(null);
  const smokeDecayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentSnap = fenHistory[fenHistory.length - 1];
  const fen = currentSnap.fen;
  const prevFen = fenHistory.length >= 2 ? fenHistory[fenHistory.length - 2].fen : null;
  const lastMove = useMemo(
    () =>
      currentSnap.move
        ? {
            from: currentSnap.move.from,
            to: currentSnap.move.to,
            color: currentSnap.move.color,
            piece: currentSnap.move.piece,
          }
        : null,
    [currentSnap.move]
  );

  const moveHistory = useMemo(
    () =>
      fenHistory
        .slice(1)
        .map((s) => s.move)
        .filter((m): m is Move => m !== null),
    [fenHistory]
  );

  const fullTimelineMoves = useMemo(
    () =>
      [...fenHistory.slice(1), ...redoStack]
        .map((s) => s.move)
        .filter((m): m is Move => m !== null),
    [fenHistory, redoStack]
  );

  const userMoveGrades = useMemo(
    () =>
      fenHistory
        .map((s) => s.grade)
        .filter((g): g is MoveGradeInfo => g !== null),
    [fenHistory]
  );

  const activePly = fenHistory.length - 1;
  const canUndo = fenHistory.length > 1;
  const canRedo = redoStack.length > 0;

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

  // Automatically trigger silent <5s Stockfish MultiPV 4 analysis on every position change
  useEffect(() => {
    const client = engineRef.current;
    if (!client) return;
    let active = true;

    const turnNow = new Chess(fen).turn();
    if (turnNow === userColor) {
      // Zero Flicker While Thinking: clear prior arrow immediately when analyzing user turn
      setPersistentArrow(null);
    }

    void client
      .analyzePosition(fen, userColor, (snapshot) => {
        if (!active) return;
        setEngineResult(snapshot);
        if (!snapshot.isSearching && snapshot.turn === userColor && snapshot.bestMove) {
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

  // Resolve active move recommendation (Expert Humanized vs Pure 3500+ Engine) only once search finishes
  const activeBestMove = useMemo(() => {
    if (!engineResult || engineResult.isSearching || engineResult.fen !== fen) {
      return null;
    }
    if (engineResult.turn !== userColor) return null;
    return playstyleMode === 'pure'
      ? (engineResult.pureBestMove ?? engineResult.bestMove)
      : engineResult.bestMove;
  }, [engineResult, fen, playstyleMode, userColor]);

  // Lock in 1 single directional arrow & target reticle once silent Stockfish search finishes
  useEffect(() => {
    if (!engineResult || engineResult.isSearching || engineResult.fen !== fen) return;
    if (engineResult.turn === userColor && activeBestMove) {
      setPersistentArrow({
        from: activeBestMove.from,
        to: activeBestMove.to,
        san: activeBestMove.san,
        phase: 'active',
        forFen: fen,
      });
    }
  }, [activeBestMove, engineResult, fen, userColor]);

  // Refine pending move grade once post-move Stockfish evaluation finishes
  useEffect(() => {
    if (!engineResult || engineResult.isSearching || engineResult.fen !== fen) return;
    setFenHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (!last.grade || last.grade.finalized || last.fen !== fen) return prev;

      const updated = finalizeMoveGradeFromPostEval(
        last.grade,
        engineResult.evalCpForUser,
        engineResult.mateInForUser
      );
      if (updated === last.grade) return prev;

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

      return [...prev.slice(0, -1), { ...last, grade: updated }];
    });
  }, [engineResult, fen, triggerSmokeTone, userColor, victoryReason]);

  // Execute move and clear redoStack on new branch
  const applyMove = useCallback(
    (from: Square, to: Square, promotion?: PieceSymbol): boolean => {
      if (victoryReason) return false;
      try {
        const chess = new Chess(fen);
        const move = chess.move({ from, to, promotion });
        const nextFen = chess.fen();
        const isUserMove = move.color === userColor;
        const userDeliveredMate = isUserMove && chess.isCheckmate();

        let gradeInfo: MoveGradeInfo | null = null;

        if (isUserMove) {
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

          const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
          const movedPiece = move.promotion ?? move.piece;
          const preAnalysis =
            preMoveAnalysisRef.current?.fen === fen ? preMoveAnalysisRef.current : null;
          gradeInfo = evaluateUserMoveFromPreAnalysis({
            moveNumber: Math.floor(moveHistory.length / 2) + 1,
            piece: movedPiece,
            uci,
            san: move.san,
            from: move.from,
            to: move.to,
            preAnalysis,
            isCheckmate: userDeliveredMate,
          });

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
        } else {
          // Opponent just moved -> clear prior arrow immediately before user-turn silent analysis
          setPersistentArrow(null);
        }

        setFenHistory((prev) => [...prev, { fen: nextFen, move, grade: gradeInfo }]);
        setRedoStack([]);
        return true;
      } catch {
        return false;
      }
    },
    [fen, moveHistory.length, triggerSmokeTone, userColor, victoryReason]
  );

  const handleUndo = useCallback(() => {
    if (fenHistory.length <= 1) return;
    const popped = fenHistory[fenHistory.length - 1];
    const nextHistory = fenHistory.slice(0, -1);
    setFenHistory(nextHistory);
    setRedoStack((prev) => [popped, ...prev]);
    setPersistentArrow(null);
    setMoveEffect(null);
    setVictoryReason(null);
    preMoveAnalysisRef.current = null;
    triggerSmokeTone('idle', true);
  }, [fenHistory, triggerSmokeTone]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const [nextSnap, ...restRedo] = redoStack;
    setFenHistory((prev) => [...prev, nextSnap]);
    setRedoStack(restRedo);
    setPersistentArrow(null);
    setMoveEffect(null);
    preMoveAnalysisRef.current = null;

    const nextChess = new Chess(nextSnap.fen);
    if (nextChess.isCheckmate() && nextSnap.move?.color === userColor) {
      setVictoryReason('checkmate');
      triggerSmokeTone('victory', true);
    } else {
      setVictoryReason(null);
      triggerSmokeTone('idle', true);
    }
  }, [redoStack, triggerSmokeTone, userColor]);

  const handleJumpToPly = useCallback(
    (targetPly: number) => {
      const full = [...fenHistory, ...redoStack];
      const clamped = Math.max(0, Math.min(full.length - 1, targetPly));
      const nextHistory = full.slice(0, clamped + 1);
      const nextRedo = full.slice(clamped + 1);
      const targetSnap = nextHistory[nextHistory.length - 1];

      setFenHistory(nextHistory);
      setRedoStack(nextRedo);
      setPersistentArrow(null);
      setMoveEffect(null);
      preMoveAnalysisRef.current = null;

      const targetChess = new Chess(targetSnap.fen);
      if (targetChess.isCheckmate() && targetSnap.move?.color === userColor) {
        setVictoryReason('checkmate');
        triggerSmokeTone('victory', true);
      } else {
        setVictoryReason(null);
        triggerSmokeTone('idle', true);
      }
    },
    [fenHistory, redoStack, triggerSmokeTone, userColor]
  );

  // Ctrl+Z / Ctrl+Y keyboard shortcuts for Undo / Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (canUndo) {
          e.preventDefault();
          handleUndo();
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        if (canRedo) {
          e.preventDefault();
          handleRedo();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canRedo, canUndo, handleRedo, handleUndo]);

  function startNewMatch(nextColor: Color): void {
    setUserColor(nextColor);
    setFenHistory([{ fen: INITIAL_FEN, move: null, grade: null }]);
    setRedoStack([]);
    setPersistentArrow(null);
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
  const matchInProgress = fenHistory.length > 1;

  // Deterministic chess.js Tactical Pin, Fork, Discovered Threat & All-Enemy-Attack Scanner
  const tacticalScan = useMemo(
    () =>
      scanTacticalThreats(fen, userColor, {
        prevFen,
        lastMove,
        engineThreatMove: engineResult?.opponentThreatMove ?? null,
      }),
    [engineResult?.opponentThreatMove, fen, lastMove, prevFen, userColor]
  );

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
                O.R.I.O.N. Chess Tactical Vision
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
                    ? 'Start a New Match or Undo to start to switch sides'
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
                    ? 'Start a New Match or Undo to start to switch sides'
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

            {/* Full Undo & Redo Controls */}
            <div className="flex items-center gap-1 rounded-xl border border-white/12 bg-slate-900/75 p-0.5">
              <button
                type="button"
                disabled={!canUndo}
                onClick={handleUndo}
                title="Undo last move (Ctrl+Z)"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Undo2 className="h-3.5 w-3.5 text-cyan-300" />
                Undo
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={handleRedo}
                title="Redo move (Ctrl+Y)"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Redo2 className="h-3.5 w-3.5 text-emerald-300" />
                Redo
              </button>
            </div>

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
                <span className="h-2 w-4 rounded-full bg-gradient-to-r from-[#EF4444] to-[#DC2626]" />
                Enemy Attack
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
              enemyAttackArrows={tacticalScan.enemyAttackArrows}
              dangerSquares={tacticalScan.dangerSquares}
              moveEffect={moveEffect}
              moveGradeBadge={latestMoveGrade}
              victoryHighlight={victoryHighlight}
              disabled={Boolean(victoryReason)}
              onMove={applyMove}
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

        {/* 3/10 (30%) Tactical Intelligence Sidebar */}
        <div className="w-full lg:h-[calc(100vh-5.75rem)] lg:w-[30%]">
          <TacticalSidebar
            userColor={userColor}
            turn={currentTurn}
            fullTimelineMoves={fullTimelineMoves}
            activePly={activePly}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onJumpToPly={handleJumpToPly}
            engineResult={engineResult}
            activeBestMove={activeBestMove}
            playstyleMode={playstyleMode}
            onTogglePlaystyle={() =>
              setPlaystyleMode((m) => (m === 'humanized' ? 'pure' : 'humanized'))
            }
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
