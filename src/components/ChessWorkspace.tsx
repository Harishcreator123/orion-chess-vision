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
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { AuthSession } from '../api/client';
import {
  evaluateUserMoveFromPreAnalysis,
  finalizeMoveGradeFromPostEval,
  isTopTierGrade,
  type MoveGradeInfo,
} from '../engine/moveGrading';
import { RacingKingsWorkerClient } from '../engine/racingKingsEngine';
import {
  applyRacingKingsMove,
  getRacingKingsStatus,
  idxToSquare,
  parseRacingKingsFen,
  RACING_KINGS_INITIAL_FEN,
  STANDARD_INITIAL_FEN,
  type GameVariant,
  type RacingKingsMove,
} from '../engine/racingKingsRules';
import {
  StockfishWorkerClient,
  type EngineAnalysisResult,
  type EnginePlaystyleMode,
} from '../engine/stockfishService';
import {
  scanRacingKingsThreats,
  scanTacticalThreats,
} from '../engine/tacticalAnalyzer';
import type { MoveEffectEvent } from './BoardEffectsLayer';
import { ChessBoard, type PersistentArrow } from './ChessBoard';
import { TacticalSidebar, type MatchOutcome } from './TacticalSidebar';
import type { SmokeReactiveTone } from './SmokeBackdrop';
import {
  announceChessMove,
  cancelVoiceAnnouncement,
  unlockVoiceAudio,
} from '../utils/voiceAnnouncer';

interface ChessWorkspaceProps {
  session: AuthSession;
  onBackToBossDashboard?: () => void;
  onReactiveSmokeTone?: (tone: SmokeReactiveTone) => void;
  onSignOut: () => Promise<void>;
}

interface HistorySnapshot {
  fen: string;
  move: Move | RacingKingsMove | null;
  grade: MoveGradeInfo | null;
  whiteOnEighth: boolean;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

function findKingSquare(
  fen: string,
  color: Color,
  gameMode: GameVariant,
  whiteOnEighth = false
): Square | null {
  if (gameMode === 'racing_kings') {
    const state = parseRacingKingsFen(fen, whiteOnEighth);
    const idx = color === 'w' ? state.whiteKingSq : state.blackKingSq;
    return idx >= 0 ? idxToSquare(idx) : null;
  }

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

function resolveSnapshotOutcome(
  snap: HistorySnapshot,
  gameMode: GameVariant,
  userColor: Color
): MatchOutcome | null {
  if (gameMode === 'racing_kings') {
    const status = getRacingKingsStatus(snap.fen, snap.whiteOnEighth);
    if (!status.isGameOver) return null;
    return {
      kind: status.status,
      winner: status.winner,
      isDraw: status.isDraw,
    };
  }

  const chess = new Chess(snap.fen);
  if (chess.isCheckmate()) {
    const winner: Color = chess.turn() === 'w' ? 'b' : 'w';
    if (winner === userColor) {
      return { kind: 'checkmate', winner, isDraw: false };
    }
    return { kind: 'checkmate', winner, isDraw: false };
  }
  if (chess.isStalemate()) {
    return { kind: 'stalemate', winner: null, isDraw: true };
  }
  if (chess.isDraw()) {
    return { kind: 'draw', winner: null, isDraw: true };
  }
  return null;
}

export const ChessWorkspace: React.FC<ChessWorkspaceProps> = ({
  session,
  onBackToBossDashboard,
  onReactiveSmokeTone,
  onSignOut,
}) => {
  // Default active mode on load: Lichess Racing Kings
  const [gameMode, setGameMode] = useState<GameVariant>('racing_kings');
  const [userColor, setUserColor] = useState<Color>('w');
  const [fenHistory, setFenHistory] = useState<HistorySnapshot[]>([
    { fen: RACING_KINGS_INITIAL_FEN, move: null, grade: null, whiteOnEighth: false },
  ]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);

  const [rkEngineReady, setRkEngineReady] = useState(false);
  const [sfEngineReady, setSfEngineReady] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [engineResult, setEngineResult] = useState<EngineAnalysisResult | null>(null);
  const [playstyleMode, setPlaystyleMode] = useState<EnginePlaystyleMode>('humanized');

  // Single locked recommendation arrow + target square cursor
  const [persistentArrow, setPersistentArrow] = useState<
    (PersistentArrow & { forFen: string }) | null
  >(null);

  const [moveEffect, setMoveEffect] = useState<MoveEffectEvent | null>(null);
  const [matchOutcome, setMatchOutcome] = useState<MatchOutcome | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState(true);

  const rkEngineRef = useRef<RacingKingsWorkerClient | null>(null);
  const sfEngineRef = useRef<StockfishWorkerClient | null>(null);
  const effectCounterRef = useRef(0);
  const preMoveAnalysisRef = useRef<EngineAnalysisResult | null>(null);
  const smokeDecayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSpokenKeyRef = useRef<string | null>(null);
  const searchRequestIdRef = useRef(0);
  const fenHistoryRef = useRef(fenHistory);
  fenHistoryRef.current = fenHistory;

  const currentSnap = fenHistory[fenHistory.length - 1];
  const fen = currentSnap.fen;
  const prevFen = fenHistory.length >= 2 ? fenHistory[fenHistory.length - 2].fen : null;

  const latestFenRef = useRef(fen);
  latestFenRef.current = fen;
  const userColorRef = useRef(userColor);
  userColorRef.current = userColor;

  const invalidatePendingAnalysis = useCallback(() => {
    searchRequestIdRef.current++;
    setPersistentArrow(null);
    setEngineResult((prev) =>
      prev
        ? {
            ...prev,
            isSearching: false,
            bestMove: null,
            pureBestMove: null,
            pvLines: [],
          }
        : null
    );
    preMoveAnalysisRef.current = null;
    lastSpokenKeyRef.current = null;
    cancelVoiceAnnouncement();
    rkEngineRef.current?.cancelActiveSearch();
    sfEngineRef.current?.cancelActiveSearch();
  }, []);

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
        .filter((m): m is Move | RacingKingsMove => m !== null),
    [fenHistory]
  );

  const fullTimelineMoves = useMemo(
    () =>
      [...fenHistory.slice(1), ...redoStack]
        .map((s) => s.move)
        .filter((m): m is Move | RacingKingsMove => m !== null),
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
      cancelVoiceAnnouncement();
      onReactiveSmokeTone?.('idle');
    };
  }, [onReactiveSmokeTone]);

  // Initialize Racing Kings Web Worker immediately on load; dispose all workers on unmount
  useEffect(() => {
    const rkClient = new RacingKingsWorkerClient();
    rkEngineRef.current = rkClient;
    let disposed = false;

    rkClient
      .init()
      .then(() => {
        if (!disposed) setRkEngineReady(true);
      })
      .catch((err) => {
        if (!disposed) {
          setEngineError(
            err instanceof Error ? err.message : 'Racing Kings worker initialization failed.'
          );
        }
      });

    return () => {
      disposed = true;
      rkClient.dispose();
      rkEngineRef.current = null;
      if (sfEngineRef.current) {
        sfEngineRef.current.dispose();
        sfEngineRef.current = null;
      }
    };
  }, []);

  // Lazily initialize Stockfish 19 WASM Web Worker when switching to Standard Chess
  useEffect(() => {
    if (gameMode !== 'standard' || sfEngineRef.current) return;
    const sfClient = new StockfishWorkerClient();
    sfEngineRef.current = sfClient;
    let cancelled = false;

    sfClient
      .init()
      .then(() => {
        if (!cancelled) setSfEngineReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setEngineError(
            err instanceof Error ? err.message : 'Stockfish worker initialization failed.'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [gameMode]);

  const currentTurn: Color = useMemo(() => {
    if (gameMode === 'racing_kings') {
      return parseRacingKingsFen(fen, currentSnap.whiteOnEighth).turn;
    }
    return new Chess(fen).turn();
  }, [currentSnap.whiteOnEighth, fen, gameMode]);

  // Trigger silent analysis on every position / mode / side change
  useEffect(() => {
    let active = true;
    const reqId = ++searchRequestIdRef.current;
    setEngineError(null);
    setPersistentArrow(null);
    cancelVoiceAnnouncement();

    const activeSideInFen = fen.split(' ')[1];
    if (activeSideInFen !== userColor || matchOutcome) {
      rkEngineRef.current?.cancelActiveSearch();
      sfEngineRef.current?.cancelActiveSearch();
      setEngineResult(null);
      return () => {
        active = false;
      };
    }

    const acceptSnapshotIfValid = (snapshot: EngineAnalysisResult): boolean => {
      if (!active) return false;
      if (reqId !== searchRequestIdRef.current) return false;
      if (snapshot.fen !== latestFenRef.current) return false;
      if (snapshot.userColor !== userColorRef.current) return false;
      if (latestFenRef.current.split(' ')[1] !== userColorRef.current) return false;
      if (snapshot.turn !== userColorRef.current) return false;
      return true;
    };

    if (gameMode === 'racing_kings') {
      const rkClient = rkEngineRef.current;
      if (!rkClient) return;

      const historySnapshot = fenHistoryRef.current;
      const historyFens = historySnapshot.map((s) => s.fen);
      const plyCount = historySnapshot.length - 1;

      void rkClient
        .analyzePosition(
          fen,
          userColor,
          (snapshot) => {
            if (!acceptSnapshotIfValid(snapshot)) return;
            setEngineResult(snapshot);
            if (!snapshot.isSearching && snapshot.turn === userColor && snapshot.bestMove) {
              preMoveAnalysisRef.current = snapshot;
            }
          },
          {
            playstyleMode,
            whiteOnEighth: currentSnap.whiteOnEighth,
            plyCount,
            historyFens,
          }
        )
        .catch((err) => {
          if (active && reqId === searchRequestIdRef.current) {
            setEngineError(
              err instanceof Error ? err.message : 'Racing Kings analysis error.'
            );
          }
        });

      return () => {
        active = false;
      };
    }

    // Standard Chess via Stockfish 19 WASM
    const sfClient = sfEngineRef.current;
    if (!sfClient) return;

    void sfClient
      .analyzePosition(fen, userColor, (snapshot) => {
        if (!acceptSnapshotIfValid(snapshot)) return;
        setEngineResult(snapshot);
        if (!snapshot.isSearching && snapshot.turn === userColor && snapshot.bestMove) {
          preMoveAnalysisRef.current = snapshot;
        }
      })
      .catch((err) => {
        if (active && reqId === searchRequestIdRef.current) {
          setEngineError(
            err instanceof Error ? err.message : 'Stockfish analysis error.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, [currentSnap.whiteOnEighth, fen, gameMode, matchOutcome, playstyleMode, userColor]);

  // Resolve active move recommendation only once search finishes & strictly on User's turn
  const activeBestMove = useMemo(() => {
    if (
      matchOutcome ||
      currentTurn !== userColor ||
      !engineResult ||
      engineResult.isSearching ||
      engineResult.fen !== fen ||
      engineResult.userColor !== userColor ||
      engineResult.turn !== userColor
    ) {
      return null;
    }
    const expectedEngine = gameMode === 'racing_kings' ? 'racing_kings' : undefined;
    if (gameMode === 'racing_kings' && engineResult.engineName !== expectedEngine) {
      return null;
    }
    if (gameMode === 'standard' && engineResult.engineName === 'racing_kings') {
      return null;
    }
    return playstyleMode === 'pure'
      ? (engineResult.pureBestMove ?? engineResult.bestMove)
      : engineResult.bestMove;
  }, [currentTurn, engineResult, fen, gameMode, matchOutcome, playstyleMode, userColor]);

  // Lock in 1 single directional arrow & target reticle strictly on User's turn
  useEffect(() => {
    if (matchOutcome || currentTurn !== userColor) {
      setPersistentArrow(null);
      return;
    }
    if (
      !engineResult ||
      engineResult.isSearching ||
      engineResult.fen !== fen ||
      engineResult.userColor !== userColor ||
      engineResult.turn !== userColor
    ) {
      return;
    }
    if (activeBestMove) {
      setPersistentArrow({
        from: activeBestMove.from,
        to: activeBestMove.to,
        san: activeBestMove.san,
        phase: 'active',
        forFen: fen,
      });
    } else {
      setPersistentArrow(null);
    }
  }, [activeBestMove, currentTurn, engineResult, fen, matchOutcome, userColor]);

  // Bold commanding voice callout when user's move recommendation locks in
  useEffect(() => {
    const liveTurn = latestFenRef.current.split(' ')[1];
    if (
      !voiceEnabled ||
      matchOutcome ||
      currentTurn !== userColor ||
      liveTurn !== userColorRef.current ||
      !engineResult ||
      engineResult.isSearching ||
      engineResult.fen !== fen ||
      engineResult.userColor !== userColor ||
      engineResult.turn !== userColor ||
      !activeBestMove
    ) {
      if (currentTurn !== userColor || !voiceEnabled || matchOutcome) {
        cancelVoiceAnnouncement();
        if (currentTurn !== userColor) {
          lastSpokenKeyRef.current = null;
        }
      }
      return;
    }

    const spokenKey = `${gameMode}|${userColor}|${fen}|${activeBestMove.uci}`;
    if (lastSpokenKeyRef.current !== spokenKey) {
      lastSpokenKeyRef.current = spokenKey;
      announceChessMove(activeBestMove.san, {
        variant: gameMode,
        turn: currentTurn,
        userColor,
      });
    }
  }, [
    activeBestMove,
    currentTurn,
    engineResult,
    fen,
    gameMode,
    matchOutcome,
    userColor,
    voiceEnabled,
  ]);

  // Refine pending move grade once post-move evaluation finishes
  useEffect(() => {
    if (!engineResult || engineResult.isSearching || engineResult.fen !== fen) return;
    setFenHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (!last.grade || last.grade.finalized || last.fen !== fen) return prev;

      const updated = finalizeMoveGradeFromPostEval(
        last.grade,
        engineResult.evalCpForUser,
        engineResult.mateInForUser,
        gameMode === 'racing_kings'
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
        if (!matchOutcome) {
          triggerSmokeTone('great');
        }
      }

      return [...prev.slice(0, -1), { ...last, grade: updated }];
    });
  }, [engineResult, fen, gameMode, matchOutcome, triggerSmokeTone, userColor]);

  // Execute move and clear redoStack on new branch
  const applyMove = useCallback(
    (from: Square, to: Square, promotion?: PieceSymbol): boolean => {
      if (matchOutcome) return false;

      if (gameMode === 'racing_kings') {
        try {
          const res = applyRacingKingsMove(
            fen,
            { from, to, promotion },
            currentSnap.whiteOnEighth
          );
          const isUserMove = res.move.color === userColor;
          let gradeInfo: MoveGradeInfo | null = null;

          if (isUserMove) {
            // Clear recommendation arrow and stop voice immediately when user plays their move
            setPersistentArrow(null);
            cancelVoiceAnnouncement();

            const uci = res.move.uci;
            const movedPiece = res.move.promotion ?? res.move.piece;
            const preAnalysis =
              preMoveAnalysisRef.current?.fen === fen &&
              preMoveAnalysisRef.current?.engineName === 'racing_kings'
                ? preMoveAnalysisRef.current
                : null;

            gradeInfo = evaluateUserMoveFromPreAnalysis({
              moveNumber: Math.floor(moveHistory.length / 2) + 1,
              piece: movedPiece,
              uci,
              san: res.move.san,
              from: res.move.from,
              to: res.move.to,
              preAnalysis,
              isRaceWin: res.winner === userColor,
              engineLabel: 'Racing Kings Engine',
            });

            effectCounterRef.current++;
            setMoveEffect({
              id: effectCounterRef.current,
              piece: movedPiece,
              color: res.move.color,
              from: res.move.from,
              to: res.move.to,
              grade: gradeInfo.grade,
            });

            if (res.isGameOver) {
              setMatchOutcome({
                kind: res.status,
                winner: res.winner,
                isDraw: res.isDraw,
              });
              if (res.winner === userColor) {
                triggerSmokeTone('victory', true);
              } else if (res.isDraw) {
                triggerSmokeTone('great');
              } else {
                triggerSmokeTone('idle', true);
              }
            } else {
              triggerSmokeTone(isTopTierGrade(gradeInfo.grade) ? 'great' : 'move');
            }
          } else {
            // Opponent moved
            setPersistentArrow(null);
            if (res.isGameOver) {
              setMatchOutcome({
                kind: res.status,
                winner: res.winner,
                isDraw: res.isDraw,
              });
              if (res.winner === userColor) {
                triggerSmokeTone('victory', true);
              } else if (res.isDraw) {
                triggerSmokeTone('great');
              } else {
                triggerSmokeTone('idle', true);
              }
            }
          }

          latestFenRef.current = res.fen;
          invalidatePendingAnalysis();

          setFenHistory((prev) => [
            ...prev,
            {
              fen: res.fen,
              move: res.move,
              grade: gradeInfo,
              whiteOnEighth: res.whiteOnEighth,
            },
          ]);
          setRedoStack([]);
          return true;
        } catch {
          return false;
        }
      }

      // Standard Chess Mode
      try {
        const chess = new Chess(fen);
        const move = chess.move({ from, to, promotion });
        const nextFen = chess.fen();
        const isUserMove = move.color === userColor;
        const userDeliveredMate = isUserMove && chess.isCheckmate();

        let gradeInfo: MoveGradeInfo | null = null;

        if (isUserMove) {
          // Strict Single-Side Isolation: clear recommendation arrow immediately on opponent's turn
          setPersistentArrow(null);
          cancelVoiceAnnouncement();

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
            setMatchOutcome({ kind: 'checkmate', winner: userColor, isDraw: false });
            triggerSmokeTone('victory', true);
          } else if (chess.isCheckmate()) {
            setMatchOutcome({
              kind: 'checkmate',
              winner: userColor === 'w' ? 'b' : 'w',
              isDraw: false,
            });
            triggerSmokeTone('idle', true);
          } else if (chess.isStalemate() || chess.isDraw()) {
            setMatchOutcome({
              kind: chess.isStalemate() ? 'stalemate' : 'draw',
              winner: null,
              isDraw: true,
            });
            triggerSmokeTone('idle', true);
          } else {
            triggerSmokeTone(isTopTierGrade(gradeInfo.grade) ? 'great' : 'move');
          }
        } else {
          // Opponent just moved -> clear prior arrow immediately before user-turn silent analysis
          setPersistentArrow(null);
          if (chess.isCheckmate()) {
            setMatchOutcome({
              kind: 'checkmate',
              winner: userColor === 'w' ? 'b' : 'w',
              isDraw: false,
            });
          } else if (chess.isStalemate() || chess.isDraw()) {
            setMatchOutcome({
              kind: chess.isStalemate() ? 'stalemate' : 'draw',
              winner: null,
              isDraw: true,
            });
          }
        }

        latestFenRef.current = nextFen;
        invalidatePendingAnalysis();

        setFenHistory((prev) => [
          ...prev,
          { fen: nextFen, move, grade: gradeInfo, whiteOnEighth: false },
        ]);
        setRedoStack([]);
        return true;
      } catch {
        return false;
      }
    },
    [
      currentSnap.whiteOnEighth,
      fen,
      gameMode,
      invalidatePendingAnalysis,
      matchOutcome,
      moveHistory.length,
      triggerSmokeTone,
      userColor,
    ]
  );

  const handleUndo = useCallback(() => {
    if (fenHistory.length <= 1) return;
    const popped = fenHistory[fenHistory.length - 1];
    const nextHistory = fenHistory.slice(0, -1);
    const restoredSnap = nextHistory[nextHistory.length - 1];

    latestFenRef.current = restoredSnap.fen;
    invalidatePendingAnalysis();
    setFenHistory(nextHistory);
    setRedoStack((prev) => [popped, ...prev]);
    setMoveEffect(null);
    setMatchOutcome(resolveSnapshotOutcome(restoredSnap, gameMode, userColor));
    triggerSmokeTone('idle', true);
  }, [fenHistory, gameMode, invalidatePendingAnalysis, triggerSmokeTone, userColor]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const [nextSnap, ...restRedo] = redoStack;
    latestFenRef.current = nextSnap.fen;
    invalidatePendingAnalysis();
    setFenHistory((prev) => [...prev, nextSnap]);
    setRedoStack(restRedo);
    setMoveEffect(null);

    const outcome = resolveSnapshotOutcome(nextSnap, gameMode, userColor);
    setMatchOutcome(outcome);
    if (outcome?.winner === userColor) {
      triggerSmokeTone('victory', true);
    } else if (outcome?.isDraw) {
      triggerSmokeTone('great');
    } else {
      triggerSmokeTone('idle', true);
    }
  }, [gameMode, invalidatePendingAnalysis, redoStack, triggerSmokeTone, userColor]);

  const handleJumpToPly = useCallback(
    (targetPly: number) => {
      const full = [...fenHistory, ...redoStack];
      const clamped = Math.max(0, Math.min(full.length - 1, targetPly));
      const nextHistory = full.slice(0, clamped + 1);
      const nextRedo = full.slice(clamped + 1);
      const targetSnap = nextHistory[nextHistory.length - 1];

      latestFenRef.current = targetSnap.fen;
      invalidatePendingAnalysis();
      setFenHistory(nextHistory);
      setRedoStack(nextRedo);
      setMoveEffect(null);

      const outcome = resolveSnapshotOutcome(targetSnap, gameMode, userColor);
      setMatchOutcome(outcome);
      if (outcome?.winner === userColor) {
        triggerSmokeTone('victory', true);
      } else if (outcome?.isDraw) {
        triggerSmokeTone('great');
      } else {
        triggerSmokeTone('idle', true);
      }
    },
    [fenHistory, gameMode, invalidatePendingAnalysis, redoStack, triggerSmokeTone, userColor]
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

  function startNewMatch(nextColor: Color, nextMode: GameVariant = gameMode): void {
    unlockVoiceAudio();
    const startFen =
      nextMode === 'racing_kings' ? RACING_KINGS_INITIAL_FEN : STANDARD_INITIAL_FEN;
    latestFenRef.current = startFen;
    userColorRef.current = nextColor;
    invalidatePendingAnalysis();
    setGameMode(nextMode);
    setUserColor(nextColor);
    setFenHistory([{ fen: startFen, move: null, grade: null, whiteOnEighth: false }]);
    setRedoStack([]);
    setMoveEffect(null);
    setMatchOutcome(null);
    setEngineResult(null);
    setEngineError(null);
    triggerSmokeTone('idle', true);
  }

  function handleSelectUserColor(nextColor: Color): void {
    if (matchInProgress) return;
    startNewMatch(nextColor, gameMode);
  }

  function handleToggleVoice(): void {
    unlockVoiceAudio();
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    if (!next) {
      cancelVoiceAnnouncement();
    } else if (
      activeBestMove &&
      currentTurn === userColor &&
      latestFenRef.current.split(' ')[1] === userColorRef.current &&
      !matchOutcome
    ) {
      lastSpokenKeyRef.current = `${gameMode}|${userColor}|${fen}|${activeBestMove.uci}`;
      announceChessMove(activeBestMove.san, {
        variant: gameMode,
        turn: currentTurn,
        userColor,
      });
    }
  }

  function handleReplayVoice(): void {
    unlockVoiceAudio();
    if (
      activeBestMove &&
      currentTurn === userColor &&
      latestFenRef.current.split(' ')[1] === userColorRef.current &&
      !matchOutcome
    ) {
      lastSpokenKeyRef.current = `${gameMode}|${userColor}|${fen}|${activeBestMove.uci}`;
      announceChessMove(activeBestMove.san, {
        variant: gameMode,
        turn: currentTurn,
        userColor,
      });
    }
  }

  function switchGameMode(nextMode: GameVariant): void {
    if (nextMode === gameMode) return;
    startNewMatch(userColor, nextMode);
  }

  function handleClaimResignationWin(): void {
    setMatchOutcome({ kind: 'resignation', winner: userColor, isDraw: false });
    triggerSmokeTone('victory', true);
  }

  const matchInProgress = fenHistory.length > 1;
  const activeEngineReady = gameMode === 'racing_kings' ? rkEngineReady : sfEngineReady;

  const tacticalScan = useMemo(() => {
    if (gameMode === 'racing_kings') {
      return scanRacingKingsThreats(fen, userColor, {
        prevFen,
        lastMove,
        whiteOnEighth: currentSnap.whiteOnEighth,
      });
    }
    return scanTacticalThreats(fen, userColor, {
      prevFen,
      lastMove,
      engineThreatMove: engineResult?.opponentThreatMove ?? null,
    });
  }, [
    currentSnap.whiteOnEighth,
    engineResult?.opponentThreatMove,
    fen,
    gameMode,
    lastMove,
    prevFen,
    userColor,
  ]);

  const latestMoveGrade =
    userMoveGrades.length > 0 ? userMoveGrades[userMoveGrades.length - 1] : null;

  const greatOrBestCount = useMemo(
    () => userMoveGrades.filter((g) => isTopTierGrade(g.grade)).length,
    [userMoveGrades]
  );

  const victoryHighlight = useMemo(() => {
    if (!matchOutcome) return null;
    if (matchOutcome.kind === 'equalizer_draw' && gameMode === 'racing_kings') {
      const wKing = findKingSquare(fen, 'w', 'racing_kings', true);
      const bKing = findKingSquare(fen, 'b', 'racing_kings', true);
      return {
        userKingSquare: findKingSquare(fen, userColor, 'racing_kings', true),
        matingPieceSquare: null,
        equalizerKingSquares: [wKing, bKing].filter((s): s is Square => s !== null),
      };
    }
    if (matchOutcome.winner !== userColor) return null;
    return {
      userKingSquare: findKingSquare(fen, userColor, gameMode, currentSnap.whiteOnEighth),
      matingPieceSquare:
        matchOutcome.kind === 'checkmate' && lastMove?.color === userColor
          ? lastMove.to
          : null,
    };
  }, [currentSnap.whiteOnEighth, fen, gameMode, lastMove, matchOutcome, userColor]);

  const totalFullMoves = Math.ceil(moveHistory.length / 2);
  const userWon = matchOutcome?.winner === userColor;
  const oppWon = Boolean(matchOutcome && matchOutcome.winner !== null && !userWon);

  const outcomeTitle = useMemo(() => {
    if (!matchOutcome) return '';
    if (matchOutcome.kind === 'resignation') return 'VICTORY — OPPONENT RESIGNED';
    if (matchOutcome.kind === 'checkmate') {
      return userWon ? 'CHECKMATE — VICTORY' : 'CHECKMATE — OPPONENT WON';
    }
    if (matchOutcome.kind === 'equalizer_draw') {
      return 'EQUALIZER DRAW — BOTH KINGS ON RANK 8';
    }
    if (matchOutcome.kind === 'white_win') {
      return userColor === 'w'
        ? '8TH RANK FINISH — VICTORY'
        : '8TH RANK FINISH — WHITE WON';
    }
    if (matchOutcome.kind === 'black_win') {
      return userColor === 'b'
        ? '8TH RANK FINISH — VICTORY'
        : '8TH RANK FINISH — BLACK WON';
    }
    if (matchOutcome.kind === 'stalemate') return 'DRAW — STALEMATE';
    return 'DRAW — 50-MOVE RULE';
  }, [matchOutcome, userColor, userWon]);

  const outcomeSubtitle = useMemo(() => {
    if (!matchOutcome) return '';
    if (gameMode === 'racing_kings') {
      if (matchOutcome.kind === 'equalizer_draw') {
        return 'White reached Rank 8 first, and Black equalized on the very next turn.';
      }
      if (userWon) {
        return 'Clinical 8th-Rank sprint with O.R.I.O.N. Racing Kings blitz precision.';
      }
      if (oppWon) {
        return 'Opponent reached Rank 8 uncontested. Review or Undo to adjust defense.';
      }
      return 'No legal moves remaining without check exposure.';
    }
    return userWon
      ? 'Clinical finish with Stockfish 19 tactical precision.'
      : 'Game concluded. Use Undo or New Match to analyze another line.';
  }, [gameMode, matchOutcome, oppWon, userWon]);

  return (
    <div
      className="flex min-h-screen flex-col"
      onPointerDownCapture={() => unlockVoiceAudio()}
    >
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

            {/* Variant Mode Header Toggle: Racing Kings (Default) vs Standard Chess */}
            <div
              role="group"
              aria-label="Game Variant Mode"
              className="flex items-center rounded-xl border border-amber-400/25 bg-slate-900/80 p-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => switchGameMode('racing_kings')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition ${
                  gameMode === 'racing_kings'
                    ? 'bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950 shadow'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                Racing Kings
              </button>
              <button
                type="button"
                onClick={() => switchGameMode('standard')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold transition ${
                  gameMode === 'standard'
                    ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Crown className="h-3.5 w-3.5" />
                Standard Chess
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Play As White / Black Selector */}
            <div className="flex items-center rounded-xl border border-white/12 bg-slate-900/75 p-0.5 text-xs">
              <button
                type="button"
                disabled={matchInProgress}
                onClick={() => handleSelectUserColor('w')}
                title={
                  matchInProgress
                    ? 'Start a New Match or Undo to start to switch sides'
                    : 'Play as White'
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
                onClick={() => handleSelectUserColor('b')}
                title={
                  matchInProgress
                    ? 'Start a New Match or Undo to start to switch sides'
                    : 'Play as Black'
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

            {/* Voice ON / OFF & Replay Controls */}
            <div className="flex items-center gap-1 rounded-xl border border-cyan-400/25 bg-slate-900/80 p-0.5 text-xs">
              <button
                type="button"
                onClick={handleToggleVoice}
                title={
                  voiceEnabled
                    ? 'Voice callouts ON (click to mute)'
                    : 'Voice callouts OFF (click to enable)'
                }
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold transition ${
                  voiceEnabled
                    ? 'bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {voiceEnabled ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
                    Voice ON
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3.5 w-3.5" />
                    Voice OFF
                  </>
                )}
              </button>
              {currentTurn === userColor && !matchOutcome && (
                <button
                  type="button"
                  disabled={!activeBestMove}
                  onClick={handleReplayVoice}
                  title="Replay spoken move command"
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium text-emerald-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Volume2 className="h-3.5 w-3.5 text-emerald-300" />
                  Replay Voice
                </button>
              )}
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

            {matchInProgress && !matchOutcome && (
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
          {/* Top Board Strip */}
          <div
            className={`relative z-10 mx-auto flex w-full max-w-[min(74vh,680px)] items-center justify-between px-1 ${
              gameMode === 'racing_kings' ? 'mb-5' : 'mb-2.5'
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`h-3 w-3 rounded-sm border border-white/25 ${
                  userColor === 'w' ? 'bg-[#262421]' : 'bg-[#f8f8f5]'
                }`}
              />
              <span className="text-xs font-semibold text-slate-200">
                {gameMode === 'racing_kings'
                  ? `Opponent: ${userColor === 'w' ? 'Black' : 'White'} • Both Race Ranks 1→8`
                  : `Opponent (${userColor === 'w' ? 'Black' : 'White'} • Top)`}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-4 rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" />
                Best Move (You)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-4 rounded-full bg-gradient-to-r from-[#EF4444] to-[#DC2626]" />
                {gameMode === 'racing_kings' ? 'Attack / Rank 7–8 Block' : 'Enemy Attack'}
              </span>
            </div>
          </div>

          {/* Centered Classic Chess.com Board + Behind-Board Canvas Effects */}
          <div className="relative flex flex-1 items-center justify-center">
            <ChessBoard
              fen={fen}
              userColor={userColor}
              variant={gameMode}
              whiteOnEighth={currentSnap.whiteOnEighth}
              lastMove={lastMove}
              persistentArrow={persistentArrow}
              enemyAttackArrows={tacticalScan.enemyAttackArrows}
              dangerSquares={tacticalScan.dangerSquares}
              moveEffect={moveEffect}
              moveGradeBadge={latestMoveGrade}
              victoryHighlight={victoryHighlight}
              disabled={Boolean(matchOutcome)}
              onMove={applyMove}
            />

            {/* Full-Board Glassmorphic Victory / Race Result Banner */}
            {matchOutcome && (
              <div className="pointer-events-auto absolute inset-x-4 bottom-4 z-40 mx-auto max-w-lg">
                <div
                  className={`glass-panel rounded-3xl bg-slate-950/85 p-5 text-center backdrop-blur-xl ${
                    userWon
                      ? 'border border-amber-300/50 shadow-[0_0_50px_rgba(251,191,36,0.3)]'
                      : matchOutcome.isDraw
                        ? 'border border-cyan-300/45 shadow-[0_0_45px_rgba(34,211,238,0.22)]'
                        : 'border border-rose-400/45 shadow-[0_0_45px_rgba(244,63,94,0.22)]'
                  }`}
                >
                  <div
                    className={`mx-auto mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl border shadow-lg ${
                      userWon
                        ? 'border-amber-300/60 bg-gradient-to-br from-amber-400/30 via-emerald-500/25 to-cyan-400/25 text-amber-200'
                        : matchOutcome.isDraw
                          ? 'border-cyan-300/50 bg-cyan-500/20 text-cyan-200'
                          : 'border-rose-300/50 bg-rose-500/20 text-rose-200'
                    }`}
                  >
                    {userWon ? <Trophy className="h-6 w-6" /> : <Flag className="h-6 w-6" />}
                  </div>
                  <h2
                    className={`bg-clip-text text-xl font-extrabold tracking-wide text-transparent ${
                      userWon
                        ? 'bg-gradient-to-r from-amber-200 via-emerald-200 to-cyan-200'
                        : matchOutcome.isDraw
                          ? 'bg-gradient-to-r from-cyan-200 via-slate-100 to-amber-200'
                          : 'bg-gradient-to-r from-rose-200 via-amber-200 to-slate-200'
                    }`}
                  >
                    {outcomeTitle}
                  </h2>
                  <p className="mt-1 text-xs text-slate-300">{outcomeSubtitle}</p>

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

                  <div className="mt-4 flex items-center gap-2">
                    {canUndo && (
                      <button
                        type="button"
                        onClick={handleUndo}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-4 py-2.5 text-xs font-semibold text-slate-200 transition hover:bg-white/15"
                      >
                        <Undo2 className="h-4 w-4 text-cyan-300" />
                        Undo
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startNewMatch(userColor)}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-emerald-400 to-cyan-400 px-5 py-2.5 text-xs font-extrabold tracking-wide text-slate-950 shadow-lg transition hover:brightness-110"
                    >
                      <RotateCcw className="h-4 w-4" />
                      New Match
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Board Strip */}
          <div className="relative z-10 mx-auto mt-2.5 flex w-full max-w-[min(74vh,680px)] items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <span
                className={`h-3 w-3 rounded-sm border border-white/25 ${
                  userColor === 'w' ? 'bg-[#f8f8f5]' : 'bg-[#262421]'
                }`}
              />
              <span className="text-xs font-semibold text-white">
                {gameMode === 'racing_kings'
                  ? `You: ${userColor === 'w' ? 'White' : 'Black'} • Start Ranks 1–2`
                  : `You (${userColor === 'w' ? 'White' : 'Black'} • Bottom)`}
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
            gameMode={gameMode}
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
            latestMoveGrade={latestMoveGrade}
            greatOrBestCount={greatOrBestCount}
            tacticalScan={tacticalScan}
            engineReady={activeEngineReady}
            engineError={engineError}
            matchOutcome={matchOutcome}
            voiceEnabled={voiceEnabled}
            onToggleVoice={handleToggleVoice}
            onReplayVoice={handleReplayVoice}
          />
        </div>
      </main>
    </div>
  );
};
