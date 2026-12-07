import React, { useEffect, useMemo, useState } from 'react';
import { Crown, Flag } from 'lucide-react';
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import type { MoveGradeInfo } from '../engine/moveGrading';
import {
  getRacingKingsLegalMoves,
  parseRacingKingsFen,
  pieceCodeToInfo,
  squareToIdx,
  type GameVariant,
} from '../engine/racingKingsRules';
import type {
  DangerSquareInfo,
  EnemyAttackArrow,
} from '../engine/tacticalAnalyzer';
import {
  BoardEffectsLayer,
  type MoveEffectEvent,
} from './BoardEffectsLayer';
import { ChessPieceSvg } from './ChessPieces';

export interface PersistentArrow {
  from: Square;
  to: Square;
  san: string;
  phase: 'active' | 'locked';
}

interface SimpleLegalMove {
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
}

interface ChessBoardProps {
  fen: string;
  userColor: Color;
  variant?: GameVariant;
  whiteOnEighth?: boolean;
  lastMove: { from: Square; to: Square; color?: Color } | null;
  persistentArrow: PersistentArrow | null;
  enemyAttackArrows?: EnemyAttackArrow[];
  dangerSquares?: DangerSquareInfo[];
  moveEffect: MoveEffectEvent | null;
  moveGradeBadge: MoveGradeInfo | null;
  victoryHighlight: {
    userKingSquare: Square | null;
    matingPieceSquare: Square | null;
    equalizerKingSquares?: Square[];
  } | null;
  disabled?: boolean;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => boolean;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

function squareToGridIndex(
  sq: Square,
  userColor: Color
): { row: number; col: number } {
  const fileIdx = sq.charCodeAt(0) - 97; // 0..7 (a..h)
  const rankIdx = Number(sq[1]) - 1; // 0..7 (1..8)
  if (userColor === 'w') {
    return { row: 7 - rankIdx, col: fileIdx };
  }
  return { row: rankIdx, col: 7 - fileIdx };
}

function gridIndexToSquare(
  row: number,
  col: number,
  userColor: Color
): Square {
  if (userColor === 'w') {
    return `${FILES[col]}${8 - row}` as Square;
  }
  return `${FILES[7 - col]}${row + 1}` as Square;
}

function computeArrowGeometry(
  from: Square,
  to: Square,
  userColor: Color,
  offsetPx = 0,
  options?: { headLen?: number; headHalfW?: number; startTrim?: number; endTrim?: number }
): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  headPoints: string;
} {
  const a = squareToGridIndex(from, userColor);
  const b = squareToGridIndex(to, userColor);

  const cx1 = a.col * 100 + 50;
  const cy1 = a.row * 100 + 50;
  const cx2 = b.col * 100 + 50;
  const cy2 = b.row * 100 + 50;

  const dx = cx2 - cx1;
  const dy = cy2 - cy1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;

  const nx = -uy * offsetPx;
  const ny = ux * offsetPx;

  const startTrim = options?.startTrim ?? 22;
  const endTrim = options?.endTrim ?? 10;
  const headLen = options?.headLen ?? 28;
  const headHalfW = options?.headHalfW ?? 16;

  const x1 = cx1 + ux * startTrim + nx;
  const y1 = cy1 + uy * startTrim + ny;

  const tipX = cx2 - ux * endTrim + nx;
  const tipY = cy2 - uy * endTrim + ny;

  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;

  const p1x = baseX - uy * headHalfW;
  const p1y = baseY + ux * headHalfW;
  const p2x = baseX + uy * headHalfW;
  const p2y = baseY - ux * headHalfW;

  return {
    x1,
    y1,
    x2: baseX,
    y2: baseY,
    headPoints: `${tipX},${tipY} ${p1x},${p1y} ${p2x},${p2y}`,
  };
}

export const ChessBoard: React.FC<ChessBoardProps> = ({
  fen,
  userColor,
  variant = 'standard',
  whiteOnEighth = false,
  lastMove,
  persistentArrow,
  enemyAttackArrows = [],
  dangerSquares = [],
  moveEffect,
  moveGradeBadge,
  victoryHighlight,
  disabled = false,
  onMove,
}) => {
  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
    color: Color;
  } | null>(null);

  useEffect(() => {
    setSelectedSquare(null);
    setPendingPromotion(null);
  }, [fen, variant]);

  // Racing Kings always shows Rank 1 at bottom and Rank 8 at top for both White and Black
  const boardOrientation: Color = variant === 'racing_kings' ? 'w' : userColor;

  const standardChess = useMemo(
    () => (variant === 'standard' ? new Chess(fen) : null),
    [fen, variant]
  );

  const rkState = useMemo(
    () =>
      variant === 'racing_kings'
        ? parseRacingKingsFen(fen, whiteOnEighth)
        : null,
    [fen, variant, whiteOnEighth]
  );

  const turn: Color =
    variant === 'racing_kings' ? (rkState?.turn ?? 'w') : (standardChess?.turn() ?? 'w');
  const isCheck = variant === 'standard' ? Boolean(standardChess?.inCheck()) : false;

  const getPieceAt = (sq: Square): { color: Color; type: PieceSymbol } | null => {
    if (variant === 'racing_kings' && rkState) {
      return pieceCodeToInfo(rkState.board[squareToIdx(sq)]);
    }
    const cell = standardChess?.get(sq);
    return cell ? { color: cell.color, type: cell.type } : null;
  };

  const getLegalMovesForSquare = (sq: Square): SimpleLegalMove[] => {
    if (variant === 'racing_kings') {
      return getRacingKingsLegalMoves(fen, { square: sq, whiteOnEighth }).map((m) => ({
        from: m.from,
        to: m.to,
        promotion: m.promotion,
      }));
    }
    if (!standardChess) return [];
    return standardChess.moves({ square: sq, verbose: true }).map((m) => ({
      from: m.from,
      to: m.to,
      promotion: m.promotion,
    }));
  };

  const legalMovesForSelected = useMemo(() => {
    if (!selectedSquare || disabled) return new Map<Square, SimpleLegalMove[]>();
    const moves =
      variant === 'racing_kings'
        ? getRacingKingsLegalMoves(fen, { square: selectedSquare, whiteOnEighth }).map((m) => ({
            from: m.from,
            to: m.to,
            promotion: m.promotion,
          }))
        : (standardChess?.moves({ square: selectedSquare, verbose: true }) ?? []).map((m) => ({
            from: m.from,
            to: m.to,
            promotion: m.promotion,
          }));
    const map = new Map<Square, SimpleLegalMove[]>();
    for (const m of moves) {
      const existing = map.get(m.to) || [];
      existing.push(m);
      map.set(m.to, existing);
    }
    return map;
  }, [disabled, fen, selectedSquare, standardChess, variant, whiteOnEighth]);

  const checkedKingSquare = useMemo(() => {
    if (!isCheck || !standardChess) return null;
    const board = standardChess.board();
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = board[r][f];
        if (piece && piece.type === 'k' && piece.color === turn) {
          return `${FILES[f]}${8 - r}` as Square;
        }
      }
    }
    return null;
  }, [isCheck, standardChess, turn]);

  function attemptMove(from: Square, to: Square): void {
    if (disabled) return;
    const moves = getLegalMovesForSquare(from);
    const matching = moves.filter((m) => m.to === to);
    if (matching.length === 0) return;

    if (matching.some((m) => m.promotion)) {
      const piece = getPieceAt(from);
      setPendingPromotion({ from, to, color: piece?.color ?? turn });
      return;
    }

    const ok = onMove(from, to);
    if (ok) {
      setSelectedSquare(null);
    }
  }

  function handleSquareClick(sq: Square): void {
    if (disabled || pendingPromotion) return;

    if (selectedSquare) {
      if (selectedSquare === sq) {
        setSelectedSquare(null);
        return;
      }
      if (legalMovesForSelected.has(sq)) {
        attemptMove(selectedSquare, sq);
        return;
      }
    }

    const piece = getPieceAt(sq);
    if (piece && piece.color === turn) {
      setSelectedSquare(sq);
    } else {
      setSelectedSquare(null);
    }
  }

  function handleDragStart(e: React.DragEvent, sq: Square): void {
    if (disabled) {
      e.preventDefault();
      return;
    }
    const piece = getPieceAt(sq);
    if (!piece || piece.color !== turn) {
      e.preventDefault();
      return;
    }
    setSelectedSquare(sq);
    e.dataTransfer.setData('text/plain', sq);
    e.dataTransfer.effectAllowed = 'move';
  }

  function handleDrop(e: React.DragEvent, targetSq: Square): void {
    e.preventDefault();
    if (disabled) return;
    const fromSq = (e.dataTransfer.getData('text/plain') || selectedSquare) as Square | '';
    if (!fromSq) return;
    if (fromSq === targetSq) return;
    const moves = getLegalMovesForSquare(fromSq);
    if (moves.some((m) => m.to === targetSq)) {
      attemptMove(fromSq, targetSq);
    }
  }

  const dangerSquareMap = useMemo(() => {
    const map = new Map<Square, DangerSquareInfo>();
    for (const info of dangerSquares) {
      map.set(info.square, info);
    }
    return map;
  }, [dangerSquares]);

  const enemyGeoms = useMemo(
    () =>
      enemyAttackArrows.map((atk) => ({
        atk,
        geom: computeArrowGeometry(atk.from, atk.to, boardOrientation, 0, {
          headLen: atk.kind === 'piece_attack' ? 22 : 18,
          headHalfW: atk.kind === 'piece_attack' ? 12 : 10,
          startTrim: 20,
          endTrim: 12,
        }),
      })),
    [boardOrientation, enemyAttackArrows]
  );

  const bestMoveArrow =
    turn === userColor && !disabled ? persistentArrow : null;
  const targetReticle = bestMoveArrow?.to ?? null;

  const bestGeom = bestMoveArrow
    ? computeArrowGeometry(
        bestMoveArrow.from,
        bestMoveArrow.to,
        boardOrientation,
        0
      )
    : null;

  const showTopBadge =
    moveGradeBadge &&
    (moveGradeBadge.grade === 'great' || moveGradeBadge.grade === 'best');

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[min(74vh,680px)] select-none">
      {/* Subtle Gold 8th Rank Finish Line Indicator (Racing Kings Mode) */}
      {variant === 'racing_kings' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-3.5 inset-x-3 z-30 flex items-center justify-center"
        >
          <div className="flex items-center gap-1.5 rounded-full border border-amber-300/60 bg-slate-950/90 px-3 py-0.5 text-[10px] font-extrabold tracking-[0.16em] text-amber-300 uppercase shadow-[0_0_16px_rgba(251,191,36,0.32)] backdrop-blur-md">
            <Flag className="h-2.5 w-2.5 text-amber-300" />
            <span>8th Rank Finish Line</span>
          </div>
        </div>
      )}

      {/* GPU-accelerated Canvas Volumetric Aura & Particle Layer directly behind/around board */}
      <BoardEffectsLayer
        userColor={userColor}
        boardOrientation={boardOrientation}
        moveEffect={moveEffect}
        victoryActive={Boolean(victoryHighlight)}
      />

      {/* Classic Chess.com Tournament Board Frame */}
      <div
        className={`relative z-10 h-full w-full overflow-hidden rounded-xl border transition-shadow duration-500 ${
          victoryHighlight
            ? 'border-amber-300/65 shadow-[0_0_55px_rgba(251,191,36,0.35),0_24px_70px_rgba(0,0,0,0.72)]'
            : moveEffect && (moveEffect.grade === 'great' || moveEffect.grade === 'best')
              ? 'border-emerald-300/50 shadow-[0_0_40px_rgba(16,185,129,0.28),0_24px_70px_rgba(0,0,0,0.68)]'
              : variant === 'racing_kings'
                ? 'border-amber-300/35 shadow-[0_24px_70px_rgba(0,0,0,0.68)]'
                : 'border-white/15 shadow-[0_24px_70px_rgba(0,0,0,0.68)]'
        }`}
      >
        <div className="grid h-full w-full grid-cols-8 grid-rows-8">
          {Array.from({ length: 64 }, (_, idx) => {
            const row = Math.floor(idx / 8);
            const col = idx % 8;
            const sq = gridIndexToSquare(row, col, boardOrientation);
            const fileIdx = sq.charCodeAt(0) - 97;
            const rankIdx = Number(sq[1]) - 1;
            const isLight = (fileIdx + rankIdx) % 2 === 1;

            const isLastMove =
              lastMove !== null && (lastMove.from === sq || lastMove.to === sq);
            const isSelected = selectedSquare === sq;
            const isCheckedKing = checkedKingSquare === sq;
            const legalTargets = legalMovesForSelected.get(sq);
            const isLegalTarget = Boolean(legalTargets && legalTargets.length > 0);
            const piece = getPieceAt(sq);

            const isArrowOrigin = bestMoveArrow?.from === sq;
            const isArrowTarget = targetReticle === sq;
            const isLockedPhase = bestMoveArrow?.phase === 'locked';

            const isVictoryKing =
              victoryHighlight?.userKingSquare === sq ||
              Boolean(victoryHighlight?.equalizerKingSquares?.includes(sq));
            const isVictoryMatePiece = victoryHighlight?.matingPieceSquare === sq;
            const dangerInfo = !victoryHighlight ? dangerSquareMap.get(sq) : undefined;
            const isBlockedFinishOnly = Boolean(
              dangerInfo?.isBlockedFinishSquare &&
                !dangerInfo.isAttacked &&
                !dangerInfo.isPinned
            );
            const isPieceAttackDanger = Boolean(
              dangerInfo &&
                (dangerInfo.isAttacked || dangerInfo.isPinned || dangerInfo.isHanging)
            );
            const isFinishRankSquare = variant === 'racing_kings' && rankIdx === 7;

            const isBadgeSquare =
              showTopBadge &&
              moveGradeBadge?.to === sq &&
              lastMove?.color === userColor &&
              lastMove?.to === sq;

            // Classic Chess.com palette (#EEEED2 light, #769656 green, #F5F682 / #B9CA43 last-move yellow)
            let bgColor = isLight ? '#EEEED2' : '#769656';
            if (isLastMove || isSelected) {
              bgColor = isLight ? '#F5F682' : '#B9CA43';
            }
            const coordColor = isLight ? '#769656' : '#EEEED2';

            return (
              <div
                key={sq}
                role="button"
                tabIndex={0}
                aria-label={`Square ${sq}${piece ? `, ${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}` : ''}`}
                onClick={() => handleSquareClick(sq)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSquareClick(sq);
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleDrop(e, sq)}
                style={{
                  backgroundColor: bgColor,
                  boxShadow: isFinishRankSquare
                    ? 'inset 0 3px 0 rgba(251, 191, 36, 0.72), inset 0 -1.5px 0 rgba(251, 191, 36, 0.32)'
                    : undefined,
                }}
                className="relative flex items-center justify-center transition-colors duration-100 focus:outline-none"
              >
                {/* Checked King crimson radial spotlight */}
                {isCheckedKing && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(239,68,68,0.92) 0%, rgba(220,38,38,0.5) 48%, transparent 74%)',
                    }}
                  />
                )}

                {/* Blocked Rank 7/8 Finish Square Red Danger Zone (Racing Kings) */}
                {isBlockedFinishOnly && dangerInfo && (
                  <>
                    <div
                      className="pointer-events-none absolute inset-[2%] z-5 rounded-[3px] border-[1.5px] border-red-500/80"
                      style={{
                        backgroundColor:
                          rankIdx === 7
                            ? 'rgba(220, 38, 38, 0.34)'
                            : 'rgba(239, 68, 68, 0.22)',
                      }}
                    />
                    <span
                      className="pointer-events-none absolute top-0.5 right-0.5 z-25 rounded bg-[#DC2626]/90 px-1 py-[1px] text-[8px] leading-none font-extrabold text-white shadow"
                      title={`Blocked by opponent attack (Rank ${rankIdx + 1} off-limits for your King)`}
                    >
                      ✕
                    </span>
                  </>
                )}

                {/* Pulsing Crimson Danger Border & Red Tint on Attacked / Hanging / Pinned User Pieces */}
                {isPieceAttackDanger && dangerInfo && !isCheckedKing && (
                  <div
                    className="animate-danger-pulse pointer-events-none absolute inset-[2%] z-5 rounded-[4px] border-[2.5px] border-[#EF4444]"
                    style={{
                      backgroundColor:
                        dangerInfo.severity === 'critical'
                          ? 'rgba(220, 38, 38, 0.34)'
                          : 'rgba(239, 68, 68, 0.24)',
                    }}
                  />
                )}
                {dangerInfo && (dangerInfo.isPinned || dangerInfo.isHanging) && (
                  <span
                    className="pointer-events-none absolute bottom-0.5 left-0.5 z-25 rounded bg-[#DC2626]/95 px-1 py-[1px] text-[8px] leading-none font-extrabold tracking-tight text-white shadow"
                    title={
                      dangerInfo.isPinned
                        ? `${dangerInfo.pinKind === 'absolute' ? 'Absolute' : 'Relative'} pin`
                        : 'Hanging piece under attack'
                    }
                  >
                    {dangerInfo.isPinned ? 'PIN' : 'HANG'}
                  </span>
                )}

                {/* Victory Spotlight Ring & Crown Glow on User King & Checkmating Piece */}
                {(isVictoryKing || isVictoryMatePiece) && (
                  <div
                    className="animate-victory-spotlight pointer-events-none absolute inset-[4%] z-10 rounded-xl border-2 border-amber-300/90"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(251,191,36,0.42) 0%, rgba(16,185,129,0.28) 58%, transparent 80%)',
                    }}
                  >
                    {isVictoryKing && (
                      <div className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-amber-200 bg-amber-400 text-slate-950 shadow-lg">
                        <Crown className="h-3 w-3" />
                      </div>
                    )}
                  </div>
                )}

                {/* Origin Square Soft Halo for Persistent Recommended Move */}
                {isArrowOrigin && !victoryHighlight && (
                  <div
                    className={`pointer-events-none absolute inset-[6%] rounded-lg border-2 ${
                      isLockedPhase
                        ? 'border-cyan-300/45 bg-cyan-400/10'
                        : 'border-emerald-400/75 bg-emerald-400/15'
                    }`}
                  />
                )}

                {/* Target Square Cursor Reticle (Active pulsing vs Locked translucent) */}
                {isArrowTarget && !victoryHighlight && (
                  <div
                    className={`pointer-events-none absolute inset-[5%] z-15 ${
                      isLockedPhase ? 'opacity-65' : 'animate-reticle-pulse'
                    }`}
                  >
                    <span
                      className={`absolute top-0 left-0 h-2.5 w-2.5 border-t-[3px] border-l-[3px] ${
                        isLockedPhase ? 'border-cyan-300/80' : 'border-cyan-300'
                      }`}
                    />
                    <span
                      className={`absolute top-0 right-0 h-2.5 w-2.5 border-t-[3px] border-r-[3px] ${
                        isLockedPhase ? 'border-cyan-300/80' : 'border-cyan-300'
                      }`}
                    />
                    <span
                      className={`absolute bottom-0 left-0 h-2.5 w-2.5 border-b-[3px] border-l-[3px] ${
                        isLockedPhase ? 'border-emerald-300/80' : 'border-emerald-400'
                      }`}
                    />
                    <span
                      className={`absolute right-0 bottom-0 h-2.5 w-2.5 border-r-[3px] border-b-[3px] ${
                        isLockedPhase ? 'border-emerald-300/80' : 'border-emerald-400'
                      }`}
                    />
                    <span
                      className={`absolute inset-[22%] rounded-full border-2 ${
                        isLockedPhase
                          ? 'border-dashed border-cyan-300/65 bg-cyan-400/10'
                          : 'border-cyan-300/90 bg-emerald-400/20 shadow-[0_0_16px_rgba(34,211,238,0.55)]'
                      }`}
                    />
                  </div>
                )}

                {/* Rank coordinate on leftmost column */}
                {col === 0 && (
                  <span
                    style={{ color: coordColor }}
                    className="pointer-events-none absolute top-0.5 left-1 text-[10px] leading-none font-bold sm:text-xs"
                  >
                    {sq[1]}
                  </span>
                )}

                {/* File coordinate on bottom row */}
                {row === 7 && (
                  <span
                    style={{ color: coordColor }}
                    className="pointer-events-none absolute right-1 bottom-0.5 text-[10px] leading-none font-bold sm:text-xs"
                  >
                    {sq[0]}
                  </span>
                )}

                {/* Legal target markers */}
                {isLegalTarget && !piece && (
                  <span className="pointer-events-none h-[28%] w-[28%] rounded-full bg-black/20" />
                )}
                {isLegalTarget && piece && (
                  <span className="pointer-events-none absolute inset-[6%] rounded-full border-[4px] border-black/22" />
                )}

                {/* Piece vector */}
                {piece && (
                  <div
                    draggable={!disabled && piece.color === turn}
                    onDragStart={(e) => handleDragStart(e, sq)}
                    className={`relative z-10 h-[86%] w-[86%] ${
                      !disabled && piece.color === turn
                        ? 'cursor-grab active:cursor-grabbing'
                        : 'cursor-pointer'
                    }`}
                  >
                    <ChessPieceSvg type={piece.type} color={piece.color} />
                  </div>
                )}

                {/* Chess.com-style Tactical Move Badge (! Great Move / ★ Best Move) */}
                {isBadgeSquare && moveGradeBadge && (
                  <div
                    title={`${moveGradeBadge.badgeLabel}: ${moveGradeBadge.reason}`}
                    className={`pointer-events-none absolute -top-1 -right-1 z-30 flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-extrabold shadow-lg ${
                      moveGradeBadge.grade === 'great'
                        ? 'border-amber-200 bg-gradient-to-r from-amber-400 to-cyan-300 text-slate-950'
                        : 'border-emerald-200 bg-gradient-to-r from-emerald-400 to-teal-300 text-slate-950'
                    }`}
                  >
                    <span>{moveGradeBadge.shortGlyph}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* SVG Tactical Arrows Overlay */}
        <svg
          viewBox="0 0 800 800"
          className="pointer-events-none absolute inset-0 z-20 h-full w-full"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="arrow-best-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#10b981" />
              <stop offset="100%" stopColor="#22d3ee" />
            </linearGradient>
            <linearGradient id="arrow-locked-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#34d399" />
              <stop offset="100%" stopColor="#38bdf8" />
            </linearGradient>
            <linearGradient id="arrow-threat-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#EF4444" />
              <stop offset="100%" stopColor="#DC2626" />
            </linearGradient>
            <filter id="arrow-shadow" x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#000000" floodOpacity="0.45" />
            </filter>
            <filter id="arrow-danger-glow" x="-25%" y="-25%" width="150%" height="150%">
              <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#DC2626" floodOpacity="0.55" />
            </filter>
            <filter id="arrow-active-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#22d3ee" floodOpacity="0.6" />
            </filter>
          </defs>

          {!victoryHighlight &&
            enemyGeoms.map(({ atk, geom }, idx) => (
              <g
                key={`${atk.from}-${atk.to}-${idx}`}
                opacity={atk.kind === 'piece_attack' ? 0.88 : 0.64}
                filter="url(#arrow-danger-glow)"
              >
                <line
                  x1={geom.x1}
                  y1={geom.y1}
                  x2={geom.x2}
                  y2={geom.y2}
                  stroke="url(#arrow-threat-grad)"
                  strokeWidth={atk.kind === 'piece_attack' ? 9.5 : 7}
                  strokeDasharray={atk.kind === 'king_zone' ? '10 7' : undefined}
                  strokeLinecap="round"
                />
                <polygon
                  points={geom.headPoints}
                  fill={atk.kind === 'piece_attack' ? '#DC2626' : '#EF4444'}
                />
              </g>
            ))}

          {bestGeom && bestMoveArrow && !victoryHighlight && (
            <g
              opacity={bestMoveArrow.phase === 'active' ? 0.94 : 0.52}
              filter={
                bestMoveArrow.phase === 'active'
                  ? 'url(#arrow-active-glow)'
                  : 'url(#arrow-shadow)'
              }
            >
              <line
                x1={bestGeom.x1}
                y1={bestGeom.y1}
                x2={bestGeom.x2}
                y2={bestGeom.y2}
                stroke={
                  bestMoveArrow.phase === 'active'
                    ? 'url(#arrow-best-grad)'
                    : 'url(#arrow-locked-grad)'
                }
                strokeWidth={bestMoveArrow.phase === 'active' ? 14 : 11}
                strokeDasharray={bestMoveArrow.phase === 'locked' ? '14 10' : undefined}
                strokeLinecap="round"
              />
              <polygon
                points={bestGeom.headPoints}
                fill={bestMoveArrow.phase === 'active' ? '#22d3ee' : '#38bdf8'}
              />
            </g>
          )}
        </svg>

        {/* Sleek Translucent Status Pill for Locked Persistent Arrow */}
        {bestMoveArrow && bestMoveArrow.phase === 'locked' && !victoryHighlight && (
          <div className="pointer-events-none absolute top-2.5 right-2.5 z-30 flex items-center gap-1.5 rounded-full border border-cyan-300/35 bg-slate-950/75 px-3 py-1 text-[11px] font-medium text-cyan-200 backdrop-blur-md shadow-lg">
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
            <span>
              Awaiting Opponent&apos;s Next Move • Locked ({bestMoveArrow.from}→
              {bestMoveArrow.to})
            </span>
          </div>
        )}

        {/* Pawn Promotion Picker Overlay */}
        {pendingPromotion && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm">
            <div className="glass-panel rounded-2xl p-4 text-center">
              <p className="mb-3 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                Choose Promotion Piece
              </p>
              <div className="flex items-center gap-2">
                {(['q', 'r', 'b', 'n'] as const).map((promo) => (
                  <button
                    key={promo}
                    type="button"
                    onClick={() => {
                      onMove(pendingPromotion.from, pendingPromotion.to, promo);
                      setPendingPromotion(null);
                      setSelectedSquare(null);
                    }}
                    className="flex h-16 w-16 items-center justify-center rounded-xl border border-white/15 bg-slate-800/80 p-2 transition hover:border-emerald-400/60 hover:bg-slate-700/90"
                  >
                    <ChessPieceSvg type={promo} color={pendingPromotion.color} />
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setPendingPromotion(null)}
                className="mt-3 text-xs text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
