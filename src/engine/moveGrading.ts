import type { PieceSymbol, Square } from 'chess.js';
import type { EngineAnalysisResult } from './stockfishService';

export type MoveGradeKind = 'great' | 'best' | 'good' | 'inaccuracy' | 'mistake';

export interface MoveGradeInfo {
  moveNumber: number;
  piece: PieceSymbol;
  uci: string;
  san: string;
  from: Square;
  to: Square;
  grade: MoveGradeKind;
  badgeLabel: string;
  shortGlyph: string;
  cpLoss: number;
  cpGain: number;
  reason: string;
  preEvalCp: number | null;
  preMateIn: number | null;
  finalized: boolean;
}

export function isTopTierGrade(grade: MoveGradeKind): boolean {
  return grade === 'great' || grade === 'best';
}

/**
 * Evaluates a user move immediately against pre-move Stockfish MultiPV lines.
 */
export function evaluateUserMoveFromPreAnalysis(params: {
  moveNumber: number;
  piece: PieceSymbol;
  uci: string;
  san: string;
  from: Square;
  to: Square;
  preAnalysis: EngineAnalysisResult | null;
  isCheckmate?: boolean;
  isRaceWin?: boolean;
  engineLabel?: string;
}): MoveGradeInfo {
  const {
    moveNumber,
    piece,
    uci,
    san,
    from,
    to,
    preAnalysis,
    isCheckmate,
    isRaceWin,
    engineLabel = 'Stockfish 19',
  } = params;

  if (isCheckmate || isRaceWin) {
    return {
      moveNumber,
      piece,
      uci,
      san,
      from,
      to,
      grade: 'great',
      badgeLabel: '! Great Move',
      shortGlyph: '!',
      cpLoss: 0,
      cpGain: 3000,
      reason: isRaceWin
        ? 'Reaches the 8th Rank finish line for victory!'
        : 'Delivers immediate checkmate!',
      preEvalCp: preAnalysis?.evalCpForUser ?? null,
      preMateIn: preAnalysis?.mateInForUser ?? null,
      finalized: true,
    };
  }

  if (!preAnalysis || preAnalysis.pvLines.length === 0) {
    return {
      moveNumber,
      piece,
      uci,
      san,
      from,
      to,
      grade: 'good',
      badgeLabel: 'Evaluating…',
      shortGlyph: '•',
      cpLoss: 0,
      cpGain: 0,
      reason: `Verifying centipawn precision with ${engineLabel}…`,
      preEvalCp: null,
      preMateIn: null,
      finalized: false,
    };
  }

  const topPv = preAnalysis.pvLines[0];
  const secondPv = preAnalysis.pvLines[1];
  const matchedPv = preAnalysis.pvLines.find((pv) => pv.uciLine[0] === uci);

  if (topPv && topPv.uciLine[0] === uci) {
    const gapOverSecond =
      topPv.evalCpForUser !== null &&
      secondPv &&
      secondPv.evalCpForUser !== null
        ? topPv.evalCpForUser - secondPv.evalCpForUser
        : 0;

    if (topPv.mateInForUser !== null && topPv.mateInForUser > 0) {
      const isRk = engineLabel !== 'Stockfish 19';
      const winMoves = isRk ? Math.ceil(topPv.mateInForUser / 2) : topPv.mateInForUser;
      return {
        moveNumber,
        piece,
        uci,
        san,
        from,
        to,
        grade: 'great',
        badgeLabel: '! Great Move',
        shortGlyph: '!',
        cpLoss: 0,
        cpGain: 0,
        reason: isRk
          ? `Forces 8th-Rank finish in ${winMoves} move${winMoves === 1 ? '' : 's'}.`
          : `Forces checkmate in ${topPv.mateInForUser} move${topPv.mateInForUser === 1 ? '' : 's'}.`,
        preEvalCp: preAnalysis.evalCpForUser,
        preMateIn: preAnalysis.mateInForUser,
        finalized: true,
      };
    }

    if (gapOverSecond >= 85) {
      return {
        moveNumber,
        piece,
        uci,
        san,
        from,
        to,
        grade: 'great',
        badgeLabel: '! Great Move',
        shortGlyph: '!',
        cpLoss: 0,
        cpGain: gapOverSecond,
        reason: `Only move maintaining a +${(gapOverSecond / 100).toFixed(2)} edge over #2.`,
        preEvalCp: preAnalysis.evalCpForUser,
        preMateIn: preAnalysis.mateInForUser,
        finalized: true,
      };
    }

    return {
      moveNumber,
      piece,
      uci,
      san,
      from,
      to,
      grade: 'best',
      badgeLabel: '★ Best Move',
      shortGlyph: '★',
      cpLoss: 0,
      cpGain: 0,
      reason: `Matches ${engineLabel} top recommendation (0 cp loss).`,
      preEvalCp: preAnalysis.evalCpForUser,
      preMateIn: preAnalysis.mateInForUser,
      finalized: true,
    };
  }

  if (
    matchedPv &&
    topPv &&
    topPv.evalCpForUser !== null &&
    matchedPv.evalCpForUser !== null
  ) {
    const cpLoss = Math.max(0, topPv.evalCpForUser - matchedPv.evalCpForUser);
    if (cpLoss <= 15) {
      return {
        moveNumber,
        piece,
        uci,
        san,
        from,
        to,
        grade: 'best',
        badgeLabel: '★ Best Move',
        shortGlyph: '★',
        cpLoss,
        cpGain: 0,
        reason: `Top-tier accuracy (${cpLoss} cp loss vs ${engineLabel} #1).`,
        preEvalCp: preAnalysis.evalCpForUser,
        preMateIn: preAnalysis.mateInForUser,
        finalized: true,
      };
    }
    if (cpLoss <= 55) {
      return {
        moveNumber,
        piece,
        uci,
        san,
        from,
        to,
        grade: 'good',
        badgeLabel: 'Good Move',
        shortGlyph: '✓',
        cpLoss,
        cpGain: 0,
        reason: `Solid continuation (${cpLoss} cp loss).`,
        preEvalCp: preAnalysis.evalCpForUser,
        preMateIn: preAnalysis.mateInForUser,
        finalized: true,
      };
    }
    return {
      moveNumber,
      piece,
      uci,
      san,
      from,
      to,
      grade: cpLoss <= 140 ? 'inaccuracy' : 'mistake',
      badgeLabel: cpLoss <= 140 ? 'Inaccuracy' : 'Mistake',
      shortGlyph: cpLoss <= 140 ? '?!' : '?',
      cpLoss,
      cpGain: 0,
      reason: `Missed stronger line (${cpLoss} cp loss).`,
      preEvalCp: preAnalysis.evalCpForUser,
      preMateIn: preAnalysis.mateInForUser,
      finalized: true,
    };
  }

  return {
    moveNumber,
    piece,
    uci,
    san,
    from,
    to,
    grade: 'good',
    badgeLabel: 'Evaluating…',
    shortGlyph: '•',
    cpLoss: 0,
    cpGain: 0,
    reason: 'Measuring post-move evaluation precision…',
    preEvalCp: preAnalysis.evalCpForUser,
    preMateIn: preAnalysis.mateInForUser,
    finalized: false,
  };
}

/**
 * Refines an unfinalized move grade once post-move Stockfish evaluation arrives.
 */
export function finalizeMoveGradeFromPostEval(
  current: MoveGradeInfo,
  postEvalCp: number | null,
  postMateIn: number | null,
  isRacingKings = false
): MoveGradeInfo {
  if (current.finalized) return current;

  if (postMateIn !== null && postMateIn > 0) {
    const winMoves = isRacingKings ? Math.ceil(postMateIn / 2) : postMateIn;
    return {
      ...current,
      grade: 'great',
      badgeLabel: '! Great Move',
      shortGlyph: '!',
      cpLoss: 0,
      cpGain: 500,
      reason: isRacingKings
        ? `Unlocks forced 8th-Rank win in ${winMoves} move${winMoves === 1 ? '' : 's'}.`
        : `Unlocks forced mate in ${postMateIn}.`,
      finalized: true,
    };
  }

  if (current.preEvalCp === null || postEvalCp === null) {
    return current;
  }

  const cpGain = postEvalCp - current.preEvalCp;
  const cpLoss = Math.max(0, current.preEvalCp - postEvalCp);

  if (cpGain >= 40) {
    return {
      ...current,
      grade: 'great',
      badgeLabel: '! Great Move',
      shortGlyph: '!',
      cpLoss: 0,
      cpGain,
      reason: `Improves position evaluation by +${(cpGain / 100).toFixed(2)}.`,
      finalized: true,
    };
  }

  if (cpLoss <= 15) {
    return {
      ...current,
      grade: 'best',
      badgeLabel: '★ Best Move',
      shortGlyph: '★',
      cpLoss,
      cpGain: Math.max(0, cpGain),
      reason: `Engine-grade precision (${cpLoss} cp loss).`,
      finalized: true,
    };
  }

  if (cpLoss <= 55) {
    return {
      ...current,
      grade: 'good',
      badgeLabel: 'Good Move',
      shortGlyph: '✓',
      cpLoss,
      cpGain: 0,
      reason: `Solid play (${cpLoss} cp loss).`,
      finalized: true,
    };
  }

  return {
    ...current,
    grade: cpLoss <= 140 ? 'inaccuracy' : 'mistake',
    badgeLabel: cpLoss <= 140 ? 'Inaccuracy' : 'Mistake',
    shortGlyph: cpLoss <= 140 ? '?!' : '?',
    cpLoss,
    cpGain: 0,
    reason: `Surrendered ${(cpLoss / 100).toFixed(2)} advantage (${cpLoss} cp loss).`,
    finalized: true,
  };
}
