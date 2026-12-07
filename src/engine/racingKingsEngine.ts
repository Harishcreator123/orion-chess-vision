import type { Color, PieceSymbol } from 'chess.js';
import {
  BB,
  BK,
  BN,
  BP,
  BQ,
  BR,
  computeShortestSafeKingPath,
  fastMoveToRacingKingsMove,
  getRacingKingsLegalMovesFast,
  getRacingKingsStatus,
  idxToSquare,
  isSquareAttackedBy,
  KING_ATTACKS,
  KNIGHT_ATTACKS,
  parseRacingKingsFen,
  squareToIdx,
  type FastMove,
  type RacingKingsBoardState,
  WB,
  WK,
  WN,
  WP,
  WQ,
  WR,
} from './racingKingsRules';
import type {
  EngineAnalysisResult,
  EngineBestMove,
  EnginePlaystyleMode,
  EnginePvLine,
} from './stockfishService';

export const RACING_KINGS_WIN_SCORE = 30_000;
const WIN_PLY_STEP = 40;
const SEARCH_INF = 1_000_000;
const WIN_THRESHOLD = 25_000;
const MAX_PLY = 64;
const TT_SIZE = 1 << 19; // 524,288 entries
const TT_MASK = TT_SIZE - 1;
const TT_EXACT = 1;
const TT_LOWER = 2;
const TT_UPPER = 3;

export const MAIN_SEARCH_BUDGET_MS = 900;
export const HARD_WATCHDOG_MS = 1200;

const PIECE_VALUES_CP = [0, 100, 315, 335, 510, 910, 0] as const;
const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'Pawn',
  n: 'Knight',
  b: 'Bishop',
  r: 'Rook',
  q: 'Queen',
  k: 'King',
};

const ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const DIAG_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

const ALL_DIRS: ReadonlyArray<readonly [number, number]> = [...ORTHO_DIRS, ...DIAG_DIRS];

// Deterministic Zobrist keys (SplitMix32)
function makeSplitMix32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x85ebca6b) >>> 0;
    t = t ^ (t >>> 13);
    t = Math.imul(t, 0xc2b2ae35) >>> 0;
    return (t ^ (t >>> 16)) >>> 0;
  };
}

const rngZ = makeSplitMix32(0x4f52494f);
const Z_PIECE_1 = new Uint32Array(13 * 64);
const Z_PIECE_2 = new Uint32Array(13 * 64);
for (let i = 0; i < 13 * 64; i++) {
  Z_PIECE_1[i] = rngZ();
  Z_PIECE_2[i] = rngZ();
}
const Z_TURN_1 = rngZ();
const Z_TURN_2 = rngZ();
const Z_W8_1 = rngZ();
const Z_W8_2 = rngZ();

function packMove(
  from: number,
  to: number,
  piece: number,
  captured: number,
  promotion: number
): number {
  return (
    (from & 63) |
    ((to & 63) << 6) |
    ((piece & 7) << 12) |
    ((captured & 7) << 15) |
    ((promotion & 7) << 18)
  );
}

function unpackMoveFrom(m: number): number {
  return m & 63;
}
function unpackMoveTo(m: number): number {
  return (m >> 6) & 63;
}
function unpackMovePiece(m: number): number {
  return (m >> 12) & 7;
}
function unpackMoveCaptured(m: number): number {
  return (m >> 15) & 7;
}
function unpackMovePromo(m: number): number {
  return (m >> 18) & 7;
}

function packedToFastMove(m: number): FastMove {
  return {
    from: unpackMoveFrom(m),
    to: unpackMoveTo(m),
    piece: unpackMovePiece(m),
    captured: unpackMoveCaptured(m),
    promotion: unpackMovePromo(m),
  };
}

function packedToUci(m: number): string {
  const from = idxToSquare(unpackMoveFrom(m));
  const to = idxToSquare(unpackMoveTo(m));
  const promo = unpackMovePromo(m);
  const promoChar =
    promo === 2 ? 'n' : promo === 3 ? 'b' : promo === 4 ? 'r' : promo === 5 ? 'q' : '';
  return `${from}${to}${promoChar}`;
}

function scoreToTT(score: number, ply: number): number {
  if (score > WIN_THRESHOLD) return score + ply * WIN_PLY_STEP;
  if (score < -WIN_THRESHOLD) return score - ply * WIN_PLY_STEP;
  return score;
}

function scoreFromTT(score: number, ply: number): number {
  if (score > WIN_THRESHOLD) return score - ply * WIN_PLY_STEP;
  if (score < -WIN_THRESHOLD) return score + ply * WIN_PLY_STEP;
  return score;
}

function winScoreAtPly(ply: number): number {
  return RACING_KINGS_WIN_SCORE - ply * WIN_PLY_STEP;
}

function winPliesFromScore(score: number): number {
  return Math.max(1, Math.round((RACING_KINGS_WIN_SCORE - Math.abs(score)) / WIN_PLY_STEP));
}

export interface RacingKingsEvalBreakdown {
  scoreSideToMoveCp: number;
  whiteSafeSteps: number;
  blackSafeSteps: number;
  whiteClearSteps: number;
  blackClearSteps: number;
  whiteRank8Control: number;
  blackRank8Control: number;
  whiteRank7Control: number;
  blackRank7Control: number;
  materialWhiteMinusBlackCp: number;
}

// Pre-allocated evaluation scratch arrays (single-threaded per worker / engine instance)
const evalAtkW = new Uint8Array(64);
const evalAtkB = new Uint8Array(64);
const evalPieceAtkW = new Uint8Array(64);
const evalPieceAtkB = new Uint8Array(64);
const evalBfsDist = new Int8Array(64);
const evalBfsQueue = new Uint8Array(64);

function populateAttackMasksWithEscort(board: Int8Array): void {
  evalAtkW.fill(0);
  evalAtkB.fill(0);
  evalPieceAtkW.fill(0);
  evalPieceAtkB.fill(0);

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0) continue;
    const isWhite = p > 0;
    const abs = Math.abs(p);
    const f = sq & 7;
    const r = sq >> 3;
    const allMask = isWhite ? evalAtkW : evalAtkB;
    const pieceMask = isWhite ? evalPieceAtkW : evalPieceAtkB;

    if (abs === WN) {
      const targets = KNIGHT_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        allMask[t] = 1;
        pieceMask[t] = 1;
      }
    } else if (abs === WK) {
      const targets = KING_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) {
        allMask[targets[i]] = 1;
      }
    } else if (abs === WP) {
      const nr = isWhite ? r + 1 : r - 1;
      if (nr >= 0 && nr < 8) {
        if (f > 0) {
          allMask[(nr << 3) | (f - 1)] = 1;
          pieceMask[(nr << 3) | (f - 1)] = 1;
        }
        if (f < 7) {
          allMask[(nr << 3) | (f + 1)] = 1;
          pieceMask[(nr << 3) | (f + 1)] = 1;
        }
      }
    } else {
      const dirs = abs === WR ? ORTHO_DIRS : abs === WB ? DIAG_DIRS : ALL_DIRS;
      for (let d = 0; d < dirs.length; d++) {
        const [df, dr] = dirs[d];
        let nf = f + df;
        let nr = r + dr;
        while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
          const nsq = (nr << 3) | nf;
          allMask[nsq] = 1;
          pieceMask[nsq] = 1;
          if (board[nsq] !== 0) break;
          nf += df;
          nr += dr;
        }
      }
    }
  }
}

function computeKingEscortBonus(
  kingSq: number,
  pieceAtkMask: Uint8Array,
  board: Int8Array,
  isWhite: boolean
): number {
  if (kingSq < 0) return 0;
  const kr = kingSq >> 3;
  const kf = kingSq & 7;
  if (kr >= 7) return 0;

  let protectedFwdSquares = 0;
  const nextRank = kr + 1;
  for (let df = -1; df <= 1; df++) {
    const nf = kf + df;
    if (nf < 0 || nf > 7) continue;
    const sq = (nextRank << 3) | nf;
    if (pieceAtkMask[sq] !== 0) {
      protectedFwdSquares++;
    }
  }

  // Side-by-side escort pieces on same rank or immediately flanking King
  let flankSupport = 0;
  for (const df of [-1, 1]) {
    const nf = kf + df;
    if (nf < 0 || nf > 7) continue;
    const sideSq = (kr << 3) | nf;
    const occ = board[sideSq];
    if ((occ !== 0 && (isWhite ? occ > 0 : occ < 0)) || pieceAtkMask[sideSq] !== 0) {
      flankSupport++;
    }
  }

  if (protectedFwdSquares === 0) {
    return flankSupport > 0 ? 25 : 0;
  }
  if (protectedFwdSquares === 1) {
    return 65 + (flankSupport > 0 ? 15 : 0);
  }
  if (protectedFwdSquares === 2) {
    return 100 + (flankSupport > 0 ? 15 : 0);
  }
  return 130;
}

function fastKingBfs(
  board: Int8Array,
  kingSq: number,
  enemyKingSq: number,
  enemyAtk: Uint8Array,
  isWhite: boolean,
  avoidOwnPieces: boolean
): number {
  if (kingSq < 0) return 99;
  if (kingSq >= 56) return 0;

  evalBfsDist.fill(-1);
  evalBfsDist[kingSq] = 0;
  let head = 0;
  let tail = 0;
  evalBfsQueue[tail++] = kingSq;

  while (head < tail) {
    const cur = evalBfsQueue[head++];
    const d = evalBfsDist[cur];
    if (cur >= 56) return d;

    const neighbors = KING_ATTACKS[cur];
    for (let i = 0; i < neighbors.length; i++) {
      const nsq = neighbors[i];
      if (evalBfsDist[nsq] !== -1) continue;
      if (enemyAtk[nsq] !== 0 || nsq === enemyKingSq) continue;
      if (avoidOwnPieces) {
        const occ = board[nsq];
        if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
      }
      evalBfsDist[nsq] = d + 1;
      evalBfsQueue[tail++] = nsq;
    }
  }
  return 99;
}

// Exponential King Rank Advancement (Rank 1..8) + Shortest Safe Path penalty (-140 cp/step)
const KING_RANK_BONUS = [0, 45, 110, 210, 350, 560, 900, 10_000] as const;
const BFS_STEP_PENALTY_CP = 140;

/**
 * Evaluates a Racing Kings position using:
 * - Material & piece activity
 * - Exponential King Rank Advancement (+45..+10000)
 * - Shortest Safe King Path BFS (-140 cp per step away from Rank 8) + Clear-Lane BFS
 * - Escort / Shielded King Bonus (+65 to +130 cp for friendly pieces covering forward squares)
 * - Exact Race-Tempo & Equalizer offset lookahead
 * - Rank 7 & Rank 8 blockade control near opponent's King
 */
export function evaluateRacingKingsPosition(
  state: RacingKingsBoardState
): RacingKingsEvalBreakdown {
  const { board, turn, whiteKingSq, blackKingSq } = state;

  populateAttackMasksWithEscort(board);

  let materialDiff = 0;
  let pieceActivityDiff = 0;

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0) continue;
    const abs = Math.abs(p);
    if (abs === WK) continue;

    const rank = sq >> 3;
    const file = sq & 7;
    const val = PIECE_VALUES_CP[abs];
    const centerFileBonus = file >= 2 && file <= 5 ? 8 : 0;
    const rankAct =
      rank === 0 ? -10 : rank === 1 ? -4 : rank >= 5 ? 16 : rank >= 2 ? 10 : 0;

    if (p > 0) {
      materialDiff += val;
      pieceActivityDiff += rankAct + centerFileBonus;
    } else {
      materialDiff -= val;
      pieceActivityDiff -= rankAct + centerFileBonus;
    }
  }

  const wSafeSteps = fastKingBfs(board, whiteKingSq, blackKingSq, evalAtkB, true, false);
  const bSafeSteps = fastKingBfs(board, blackKingSq, whiteKingSq, evalAtkW, false, false);
  const wClearSteps = fastKingBfs(board, whiteKingSq, blackKingSq, evalAtkB, true, true);
  const bClearSteps = fastKingBfs(board, blackKingSq, whiteKingSq, evalAtkW, false, true);

  let whiteScore = materialDiff + pieceActivityDiff;

  // Exponential King Rank advancement (Rank 2 -> 8)
  const wKingRank = whiteKingSq >= 0 ? whiteKingSq >> 3 : 0;
  const bKingRank = blackKingSq >= 0 ? blackKingSq >> 3 : 0;
  const wKingFile = whiteKingSq >= 0 ? whiteKingSq & 7 : 7;
  const bKingFile = blackKingSq >= 0 ? blackKingSq & 7 : 0;

  whiteScore += KING_RANK_BONUS[wKingRank] - KING_RANK_BONUS[bKingRank];

  // Shortest Safe King Path (BFS): -140 cp per step away from Rank 8
  const wBfsPenalty = wSafeSteps >= 99 ? 1400 : wSafeSteps * BFS_STEP_PENALTY_CP;
  const bBfsPenalty = bSafeSteps >= 99 ? 1400 : bSafeSteps * BFS_STEP_PENALTY_CP;
  whiteScore += bBfsPenalty - wBfsPenalty;

  // Escort / Shielded King Bonus (+65 to +130 cp for protecting forward King squares)
  const wEscort = computeKingEscortBonus(whiteKingSq, evalPieceAtkW, board, true);
  const bEscort = computeKingEscortBonus(blackKingSq, evalPieceAtkB, board, false);
  whiteScore += wEscort - bEscort;

  // Clear-lane penalty if friendly pieces obstruct King's shortest lane
  if (wSafeSteps < 99) {
    if (wClearSteps >= 99) {
      whiteScore -= 70;
    } else if (wClearSteps > wSafeSteps) {
      whiteScore -= (wClearSteps - wSafeSteps) * 34;
    }
  }
  if (bSafeSteps < 99) {
    if (bClearSteps >= 99) {
      whiteScore += 70;
    } else if (bClearSteps > bSafeSteps) {
      whiteScore += (bClearSteps - bSafeSteps) * 34;
    }
  }

  // Exact Equalizer-aware race tempo advantage
  if (wSafeSteps < 99 && bSafeSteps < 99) {
    const wPlies = wSafeSteps === 0 ? 0 : 2 * wSafeSteps - (turn === 'w' ? 1 : 0);
    const bPlies = bSafeSteps === 0 ? 0 : 2 * bSafeSteps - (turn === 'b' ? 1 : 0);
    if (bPlies > wPlies + 1) {
      whiteScore += Math.min(480, (bPlies - (wPlies + 1)) * 85);
    } else if (bPlies < wPlies) {
      whiteScore -= Math.min(480, (wPlies - bPlies) * 85);
    }
  }

  // Rank 7 & Rank 8 Blockade Control (heavily weight squares in front of opponent King)
  let whiteRank8Control = 0;
  let blackRank8Control = 0;
  let whiteRank7Control = 0;
  let blackRank7Control = 0;

  for (let f = 0; f < 8; f++) {
    const sq8 = 56 + f;
    const sq7 = 48 + f;
    const nearBKing = Math.abs(f - bKingFile) <= 2 ? 1 : 0;
    const nearWKing = Math.abs(f - wKingFile) <= 2 ? 1 : 0;

    if (evalAtkW[sq8]) {
      whiteRank8Control++;
      whiteScore += 18 + nearBKing * (bKingRank >= 3 ? 28 : 10);
    }
    if (evalAtkB[sq8]) {
      blackRank8Control++;
      whiteScore -= 18 + nearWKing * (wKingRank >= 3 ? 28 : 10);
    }

    if (evalAtkW[sq7]) {
      whiteRank7Control++;
      whiteScore += 12 + nearBKing * (bKingRank >= 2 ? 18 : 6);
    }
    if (evalAtkB[sq7]) {
      blackRank7Control++;
      whiteScore -= 12 + nearWKing * (wKingRank >= 2 ? 18 : 6);
    }
  }

  // King forward mobility (safe neighbor squares on rank + 1)
  if (whiteKingSq >= 0) {
    const kNeighbors = KING_ATTACKS[whiteKingSq];
    let safeFwd = 0;
    for (let i = 0; i < kNeighbors.length; i++) {
      const nsq = kNeighbors[i];
      if ((nsq >> 3) > wKingRank && evalAtkB[nsq] === 0 && nsq !== blackKingSq) {
        const occ = board[nsq];
        if (occ <= 0) safeFwd++;
      }
    }
    whiteScore += safeFwd * 16;
  }

  if (blackKingSq >= 0) {
    const kNeighbors = KING_ATTACKS[blackKingSq];
    let safeFwd = 0;
    for (let i = 0; i < kNeighbors.length; i++) {
      const nsq = kNeighbors[i];
      if ((nsq >> 3) < 8 && (nsq >> 3) > bKingRank && evalAtkW[nsq] === 0 && nsq !== whiteKingSq) {
        const occ = board[nsq];
        if (occ >= 0) safeFwd++;
      }
    }
    whiteScore -= safeFwd * 16;
  }

  // Slight tempo bonus for side to move in sharp positions
  const sideSign = turn === 'w' ? 1 : -1;
  whiteScore += sideSign * 14;

  return {
    scoreSideToMoveCp: whiteScore * sideSign,
    whiteSafeSteps: wSafeSteps,
    blackSafeSteps: bSafeSteps,
    whiteClearSteps: wClearSteps,
    blackClearSteps: bClearSteps,
    whiteRank8Control,
    blackRank8Control,
    whiteRank7Control,
    blackRank7Control,
    materialWhiteMinusBlackCp: materialDiff,
  };
}

export interface RacingKingsSearchOptions {
  userColor: Color;
  softBudgetMs?: number;
  hardCapMs?: number;
  maxDepth?: number;
  playstyleMode?: EnginePlaystyleMode;
  whiteOnEighth?: boolean;
  plyCount?: number;
  historyFens?: string[];
  rng?: () => number;
  multiPvCount?: number;
}

export interface RacingKingsSearchOutput {
  depth: number;
  nodes: number;
  elapsedMs: number;
  evalCpForUser: number;
  winInPliesForUser: number | null;
  pvLines: EnginePvLine[];
  bestMove: EngineBestMove | null;
  pureBestMove: EngineBestMove | null;
  evalBreakdown: RacingKingsEvalBreakdown;
}

function hasSafeKingForwardStep(
  board: Int8Array,
  turn: Color,
  ownKingSq: number,
  oppKingSq: number
): boolean {
  if (ownKingSq < 0) return false;
  const kr = ownKingSq >> 3;
  const kf = ownKingSq & 7;
  if (kr >= 7) return false;

  const isWhite = turn === 'w';
  const oppColor: Color = isWhite ? 'b' : 'w';
  const nextRank = kr + 1;

  for (let df = -1; df <= 1; df++) {
    const nf = kf + df;
    if (nf < 0 || nf > 7) continue;
    const to = (nextRank << 3) | nf;
    if (to === oppKingSq) continue;
    const occ = board[to];
    if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;

    const origFrom = board[ownKingSq];
    board[ownKingSq] = 0;
    board[to] = origFrom;
    const selfChk = isSquareAttackedBy(board, to, oppColor);
    const oppChk =
      !selfChk && oppKingSq >= 0 && isSquareAttackedBy(board, oppKingSq, turn);
    board[ownKingSq] = origFrom;
    board[to] = occ;

    if (!selfChk && !oppChk) return true;
  }
  return false;
}

function doesPieceShieldSquare(pieceAbs: number, fromSq: number, targetSq: number): boolean {
  if (fromSq === targetSq || pieceAbs === WK) return false;
  const ff = fromSq & 7;
  const fr = fromSq >> 3;
  const tf = targetSq & 7;
  const tr = targetSq >> 3;
  const df = Math.abs(ff - tf);
  const dr = Math.abs(fr - tr);
  if (pieceAbs === WN) return df * dr === 2;
  if (pieceAbs === WB) return df === dr;
  if (pieceAbs === WR) return df === 0 || dr === 0;
  if (pieceAbs === WQ) return df === 0 || dr === 0 || df === dr;
  return false;
}

function checkKingPathInteraction(
  from: number,
  to: number,
  pieceAbs: number,
  ownKingSq: number
): { clearsKingForward: boolean; shieldsKingForward: boolean } {
  if (ownKingSq < 0 || pieceAbs === WK) {
    return { clearsKingForward: false, shieldsKingForward: false };
  }
  const kr = ownKingSq >> 3;
  const kf = ownKingSq & 7;
  if (kr >= 7) {
    return { clearsKingForward: false, shieldsKingForward: false };
  }
  const nextRank = kr + 1;
  const clearsKingForward =
    (from >> 3) === nextRank && Math.abs((from & 7) - kf) <= 1;

  let shieldsKingForward = false;
  for (let df = -1; df <= 1; df++) {
    const nf = kf + df;
    if (nf < 0 || nf > 7) continue;
    const fwdSq = (nextRank << 3) | nf;
    if (doesPieceShieldSquare(pieceAbs, to, fwdSq)) {
      shieldsKingForward = true;
      break;
    }
  }
  return { clearsKingForward, shieldsKingForward };
}

/**
 * Scores a Racing Kings move for alpha-beta move ordering:
 * - Boosts King forward rank advances (+850)
 * - Boosts moves that shield or clear the King's forward path (+550)
 */
export function scoreMoveForOrdering(params: {
  from: number;
  to: number;
  piece: number;
  captured: number;
  isTtMove?: boolean;
  isKiller?: number;
  historyScore?: number;
  clearsKingForward?: boolean;
  shieldsKingForward?: boolean;
}): number {
  if (params.isTtMove) return 100_000;

  const fromRank = params.from >> 3;
  const toRank = params.to >> 3;

  if (params.piece === WK && params.to >= 56) {
    return 50_000;
  }

  if (params.piece === WK) {
    if (toRank > fromRank) {
      return 850 + toRank * 80 + (params.captured !== 0 ? 400 : 0);
    }
    if (toRank === fromRank) {
      return 120 + (params.captured !== 0 ? 250 : 0);
    }
    return -100;
  }

  const pathBonus =
    params.clearsKingForward || params.shieldsKingForward ? 550 : 0;

  if (params.captured !== 0) {
    const victimVal = PIECE_VALUES_CP[params.captured];
    const attackerPenalty = Math.floor(PIECE_VALUES_CP[params.piece] / 4);
    return (
      450 +
      victimVal -
      attackerPenalty +
      pathBonus +
      (toRank >= 5 ? 180 : 0)
    );
  }

  let score = pathBonus;
  if (params.isKiller === 1) score += 350;
  else if (params.isKiller === 2) score += 300;

  if (fromRank <= 1 && toRank >= 2) score += 90;
  if (toRank >= 5) score += 70;
  if (params.historyScore) {
    score += Math.min(250, Math.floor(params.historyScore / 1000));
  }
  return score;
}

/**
 * Reusable high-speed Alpha-Beta + Zobrist TT + BFS Racing Kings search engine.
 */
export class RacingKingsSearcher {
  private ttKey1 = new Uint32Array(TT_SIZE);
  private ttKey2 = new Uint32Array(TT_SIZE);
  private ttScore = new Int32Array(TT_SIZE);
  private ttDepth = new Int8Array(TT_SIZE);
  private ttFlag = new Uint8Array(TT_SIZE);
  private ttBestMove = new Int32Array(TT_SIZE);

  private moveLists: Int32Array[] = Array.from({ length: MAX_PLY + 4 }, () => new Int32Array(256));
  private moveScores: Int32Array[] = Array.from({ length: MAX_PLY + 4 }, () => new Int32Array(256));
  private killers1 = new Int32Array(MAX_PLY + 4);
  private killers2 = new Int32Array(MAX_PLY + 4);
  private historyHeuristic = new Int32Array(13 * 64);

  // Triangular PV table
  private pvTable = Array.from({ length: MAX_PLY + 4 }, () => new Int32Array(MAX_PLY + 4));
  private pvLength = new Int32Array(MAX_PLY + 4);

  // Repetition stack
  private repHash1 = new Uint32Array(512);
  private repHash2 = new Uint32Array(512);
  private repCount = 0;

  // Live mutable board state during search
  private board = new Int8Array(64);
  private turn: Color = 'w';
  private whiteKingSq = -1;
  private blackKingSq = -1;
  private whiteOnEighth = false;
  private halfmoveClock = 0;
  private h1 = 0;
  private h2 = 0;

  private nodes = 0;
  private aborted = false;
  private softDeadlineTs = 0;
  private hardDeadlineTs = 0;

  clearTT(): void {
    this.ttFlag.fill(0);
    this.historyHeuristic.fill(0);
  }

  private computeHashFromState(): [number, number] {
    let x1 = 0;
    let x2 = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p !== 0) {
        const idx = (p + 6) * 64 + sq;
        x1 ^= Z_PIECE_1[idx];
        x2 ^= Z_PIECE_2[idx];
      }
    }
    if (this.turn === 'b') {
      x1 ^= Z_TURN_1;
      x2 ^= Z_TURN_2;
    }
    if (this.whiteOnEighth) {
      x1 ^= Z_W8_1;
      x2 ^= Z_W8_2;
    }
    return [x1 >>> 0, x2 >>> 0];
  }

  private loadState(state: RacingKingsBoardState, historyFens?: string[]): void {
    this.board.set(state.board);
    this.turn = state.turn;
    this.whiteKingSq = state.whiteKingSq;
    this.blackKingSq = state.blackKingSq;
    this.whiteOnEighth = state.whiteOnEighth;
    this.halfmoveClock = state.halfmoveClock;
    const [x1, x2] = this.computeHashFromState();
    this.h1 = x1;
    this.h2 = x2;

    this.repCount = 0;
    if (historyFens && historyFens.length > 0) {
      for (const hFen of historyFens.slice(-100)) {
        try {
          const hs = parseRacingKingsFen(hFen);
          let a1 = 0;
          let a2 = 0;
          for (let sq = 0; sq < 64; sq++) {
            const p = hs.board[sq];
            if (p !== 0) {
              const idx = (p + 6) * 64 + sq;
              a1 ^= Z_PIECE_1[idx];
              a2 ^= Z_PIECE_2[idx];
            }
          }
          if (hs.turn === 'b') {
            a1 ^= Z_TURN_1;
            a2 ^= Z_TURN_2;
          }
          if (hs.whiteOnEighth) {
            a1 ^= Z_W8_1;
            a2 ^= Z_W8_2;
          }
          if (this.repCount < this.repHash1.length) {
            this.repHash1[this.repCount] = a1 >>> 0;
            this.repHash2[this.repCount] = a2 >>> 0;
            this.repCount++;
          }
        } catch {
          // ignore invalid history entry
        }
      }
    } else {
      this.repHash1[0] = x1;
      this.repHash2[0] = x2;
      this.repCount = 1;
    }
  }

  private isSearchRepetition(): boolean {
    // Check if current position already appeared earlier in the game/search path
    const limit = Math.max(0, this.repCount - 1);
    for (let i = limit - 2; i >= 0; i -= 2) {
      if (this.repHash1[i] === this.h1 && this.repHash2[i] === this.h2) {
        return true;
      }
    }
    return false;
  }

  private generateMovesAtPly(ply: number, capturesOnly = false): number {
    const list = this.moveLists[ply];
    let count = 0;

    const isWhite = this.turn === 'w';
    const oppColor: Color = isWhite ? 'b' : 'w';
    const ownKingSqInit = isWhite ? this.whiteKingSq : this.blackKingSq;
    const oppKingSq = isWhite ? this.blackKingSq : this.whiteKingSq;

    const tryAdd = (from: number, to: number, pieceAbs: number, promo = 0) => {
      const capSigned = this.board[to];
      const capAbs = Math.abs(capSigned);
      if (capAbs === WK) return;
      if (capturesOnly && capAbs === 0 && !(pieceAbs === WK && to >= 56)) {
        return;
      }

      const origFrom = this.board[from];
      this.board[from] = 0;
      this.board[to] = promo > 0 ? (isWhite ? promo : -promo) : origFrom;

      const ownKingSq = pieceAbs === WK ? to : ownKingSqInit;
      const illegalOwn =
        ownKingSq >= 0 && isSquareAttackedBy(this.board, ownKingSq, oppColor);
      const illegalOpp =
        !illegalOwn && oppKingSq >= 0 && isSquareAttackedBy(this.board, oppKingSq, this.turn);

      this.board[from] = origFrom;
      this.board[to] = capSigned;

      if (!illegalOwn && !illegalOpp) {
        list[count++] = packMove(from, to, pieceAbs, capAbs, promo);
      }
    };

    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p === 0 || (isWhite ? p < 0 : p > 0)) continue;
      const abs = Math.abs(p);
      const f = sq & 7;
      const r = sq >> 3;

      if (abs === WN) {
        const targets = KNIGHT_ATTACKS[sq];
        for (let i = 0; i < targets.length; i++) {
          const to = targets[i];
          const occ = this.board[to];
          if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
          tryAdd(sq, to, WN);
        }
      } else if (abs === WK) {
        const targets = KING_ATTACKS[sq];
        for (let i = 0; i < targets.length; i++) {
          const to = targets[i];
          const occ = this.board[to];
          if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
          tryAdd(sq, to, WK);
        }
      } else if (abs === WP) {
        const dir = isWhite ? 1 : -1;
        const nr = r + dir;
        if (nr >= 0 && nr < 8) {
          if (!capturesOnly) {
            const fwd = (nr << 3) | f;
            if (this.board[fwd] === 0) {
              if (nr === 7 || nr === 0) {
                tryAdd(sq, fwd, WP, WQ);
              } else {
                tryAdd(sq, fwd, WP);
              }
            }
          }
          for (const df of [-1, 1]) {
            const nf = f + df;
            if (nf < 0 || nf > 7) continue;
            const capSq = (nr << 3) | nf;
            const occ = this.board[capSq];
            if (occ !== 0 && (isWhite ? occ < 0 : occ > 0)) {
              if (nr === 7 || nr === 0) {
                tryAdd(sq, capSq, WP, WQ);
              } else {
                tryAdd(sq, capSq, WP);
              }
            }
          }
        }
      } else {
        const dirs = abs === WR ? ORTHO_DIRS : abs === WB ? DIAG_DIRS : ALL_DIRS;
        for (let d = 0; d < dirs.length; d++) {
          const [df, dr] = dirs[d];
          let nf = f + df;
          let nr = r + dr;
          while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
            const to = (nr << 3) | nf;
            const occ = this.board[to];
            if (occ === 0) {
              if (!capturesOnly) tryAdd(sq, to, abs);
            } else {
              if (isWhite ? occ < 0 : occ > 0) {
                tryAdd(sq, to, abs);
              }
              break;
            }
            nf += df;
            nr += dr;
          }
        }
      }
    }

    return count;
  }

  private hasBlackEqualizerMoveInternal(): boolean {
    if (this.turn !== 'b') return false;
    const bk = this.blackKingSq;
    if (bk < 48 || bk >= 56) return false;
    const targets = KING_ATTACKS[bk];
    const origFrom = this.board[bk];

    for (let i = 0; i < targets.length; i++) {
      const to = targets[i];
      if (to < 56) continue;
      const occ = this.board[to];
      if (occ < 0 || occ === WK) continue;

      this.board[bk] = 0;
      this.board[to] = origFrom;
      const selfChk = isSquareAttackedBy(this.board, to, 'w');
      const oppChk =
        !selfChk &&
        this.whiteKingSq >= 0 &&
        isSquareAttackedBy(this.board, this.whiteKingSq, 'b');
      this.board[bk] = origFrom;
      this.board[to] = occ;

      if (!selfChk && !oppChk) return true;
    }
    return false;
  }

  private scoreMovesAtPly(ply: number, count: number, ttMove: number): void {
    const list = this.moveLists[ply];
    const scores = this.moveScores[ply];
    const k1 = this.killers1[ply];
    const k2 = this.killers2[ply];
    const isWhite = this.turn === 'w';
    const ownKingSq = isWhite ? this.whiteKingSq : this.blackKingSq;

    for (let i = 0; i < count; i++) {
      const m = list[i];
      const from = unpackMoveFrom(m);
      const to = unpackMoveTo(m);
      const piece = unpackMovePiece(m);
      const captured = unpackMoveCaptured(m);
      const { clearsKingForward, shieldsKingForward } = checkKingPathInteraction(
        from,
        to,
        piece,
        ownKingSq
      );
      const signedPiece = isWhite ? piece : -piece;
      const hIdx = (signedPiece + 6) * 64 + to;

      scores[i] = scoreMoveForOrdering({
        from,
        to,
        piece,
        captured,
        isTtMove: m === ttMove,
        isKiller: m === k1 ? 1 : m === k2 ? 2 : 0,
        historyScore: this.historyHeuristic[hIdx],
        clearsKingForward,
        shieldsKingForward,
      });
    }
  }

  private pickNextMove(ply: number, startIdx: number, count: number): number {
    const list = this.moveLists[ply];
    const scores = this.moveScores[ply];
    let bestIdx = startIdx;
    let bestScore = scores[startIdx];
    for (let j = startIdx + 1; j < count; j++) {
      if (scores[j] > bestScore) {
        bestScore = scores[j];
        bestIdx = j;
      }
    }
    if (bestIdx !== startIdx) {
      const tmpM = list[startIdx];
      list[startIdx] = list[bestIdx];
      list[bestIdx] = tmpM;
      const tmpS = scores[startIdx];
      scores[startIdx] = scores[bestIdx];
      scores[bestIdx] = tmpS;
    }
    return list[startIdx];
  }

  private makeMove(m: number): {
    capturedSigned: number;
    prevWKing: number;
    prevBKing: number;
    prevW8: boolean;
    prevHalfmove: number;
    prevH1: number;
    prevH2: number;
  } {
    const from = unpackMoveFrom(m);
    const to = unpackMoveTo(m);
    const piece = unpackMovePiece(m);
    const promo = unpackMovePromo(m);

    const movedSigned = this.board[from];
    const capturedSigned = this.board[to];
    const prevWKing = this.whiteKingSq;
    const prevBKing = this.blackKingSq;
    const prevW8 = this.whiteOnEighth;
    const prevHalfmove = this.halfmoveClock;
    const prevH1 = this.h1;
    const prevH2 = this.h2;

    const isWhite = this.turn === 'w';
    const placedSigned = promo > 0 ? (isWhite ? promo : -promo) : movedSigned;

    // Update Zobrist: remove moved piece from `from`
    const idxFrom = (movedSigned + 6) * 64 + from;
    this.h1 ^= Z_PIECE_1[idxFrom];
    this.h2 ^= Z_PIECE_2[idxFrom];

    // Remove captured piece at `to` if any
    if (capturedSigned !== 0) {
      const idxCap = (capturedSigned + 6) * 64 + to;
      this.h1 ^= Z_PIECE_1[idxCap];
      this.h2 ^= Z_PIECE_2[idxCap];
    }

    // Add placed piece at `to`
    const idxTo = (placedSigned + 6) * 64 + to;
    this.h1 ^= Z_PIECE_1[idxTo];
    this.h2 ^= Z_PIECE_2[idxTo];

    this.board[from] = 0;
    this.board[to] = placedSigned;

    if (piece === WK) {
      if (isWhite) this.whiteKingSq = to;
      else this.blackKingSq = to;
    }

    if (prevW8) {
      this.h1 ^= Z_W8_1;
      this.h2 ^= Z_W8_2;
    }
    const nextW8 = isWhite && piece === WK && to >= 56;
    this.whiteOnEighth = nextW8;
    if (nextW8) {
      this.h1 ^= Z_W8_1;
      this.h2 ^= Z_W8_2;
    }

    this.turn = isWhite ? 'b' : 'w';
    this.h1 = (this.h1 ^ Z_TURN_1) >>> 0;
    this.h2 = (this.h2 ^ Z_TURN_2) >>> 0;

    this.halfmoveClock = capturedSigned !== 0 || piece === WP ? 0 : prevHalfmove + 1;

    if (this.repCount < this.repHash1.length) {
      this.repHash1[this.repCount] = this.h1;
      this.repHash2[this.repCount] = this.h2;
      this.repCount++;
    }

    return {
      capturedSigned,
      prevWKing,
      prevBKing,
      prevW8,
      prevHalfmove,
      prevH1,
      prevH2,
    };
  }

  private unmakeMove(
    m: number,
    undo: {
      capturedSigned: number;
      prevWKing: number;
      prevBKing: number;
      prevW8: boolean;
      prevHalfmove: number;
      prevH1: number;
      prevH2: number;
    }
  ): void {
    const from = unpackMoveFrom(m);
    const to = unpackMoveTo(m);
    const piece = unpackMovePiece(m);
    const promo = unpackMovePromo(m);

    this.turn = this.turn === 'w' ? 'b' : 'w';
    const isWhite = this.turn === 'w';
    const origPieceSigned = promo > 0 ? (isWhite ? piece : -piece) : this.board[to];

    this.board[from] = origPieceSigned;
    this.board[to] = undo.capturedSigned;
    this.whiteKingSq = undo.prevWKing;
    this.blackKingSq = undo.prevBKing;
    this.whiteOnEighth = undo.prevW8;
    this.halfmoveClock = undo.prevHalfmove;
    this.h1 = undo.prevH1;
    this.h2 = undo.prevH2;
    if (this.repCount > 0) this.repCount--;
  }

  private evalCurrentBoardCp(): number {
    return evaluateRacingKingsPosition({
      board: this.board,
      turn: this.turn,
      halfmoveClock: this.halfmoveClock,
      fullmoveNumber: 1,
      whiteKingSq: this.whiteKingSq,
      blackKingSq: this.blackKingSq,
      whiteOnEighth: this.whiteOnEighth,
    }).scoreSideToMoveCp;
  }

  private quiescence(ply: number, alpha: number, beta: number, qDepth: number): number {
    this.nodes++;
    if ((this.nodes & 511) === 0 && performance.now() >= this.softDeadlineTs) {
      this.aborted = true;
      return 0;
    }
    if (this.aborted || ply >= MAX_PLY) {
      return this.evalCurrentBoardCp();
    }

    if (this.whiteOnEighth && this.turn === 'b') {
      return this.hasBlackEqualizerMoveInternal() ? 0 : -winScoreAtPly(ply);
    }

    const standPat = this.evalCurrentBoardCp();
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    if (qDepth <= 0) return alpha;

    const count = this.generateMovesAtPly(ply, true);
    if (count === 0) return alpha;

    this.scoreMovesAtPly(ply, count, 0);

    for (let i = 0; i < count; i++) {
      const m = this.pickNextMove(ply, i, count);
      const piece = unpackMovePiece(m);
      const to = unpackMoveTo(m);

      // Immediate Black finish on Rank 8 wins instantly
      if (this.turn === 'b' && !this.whiteOnEighth && piece === WK && to >= 56) {
        return winScoreAtPly(ply + 1);
      }

      const undo = this.makeMove(m);
      const score = -this.quiescence(ply + 1, -beta, -alpha, qDepth - 1);
      this.unmakeMove(m, undo);

      if (this.aborted) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }

    return alpha;
  }

  private alphaBeta(
    depth: number,
    ply: number,
    alpha: number,
    beta: number,
    pvNode: boolean
  ): number {
    this.pvLength[ply] = ply;
    this.nodes++;

    if ((this.nodes & 511) === 0 && performance.now() >= this.softDeadlineTs) {
      this.aborted = true;
      return 0;
    }
    if (this.aborted) return 0;

    // Exact Equalizer terminal check inside search
    if (this.whiteOnEighth && this.turn === 'b') {
      return this.hasBlackEqualizerMoveInternal() ? 0 : -winScoreAtPly(ply);
    }

    if (this.halfmoveClock >= 100) {
      return 0;
    }

    if (ply > 0 && this.isSearchRepetition()) {
      return 0;
    }

    if (depth <= 0 || ply >= MAX_PLY) {
      return this.quiescence(ply, alpha, beta, 4);
    }

    // TT lookup
    const ttIdx = this.h1 & TT_MASK;
    let ttMove = 0;
    if (this.ttKey1[ttIdx] === this.h1 && this.ttKey2[ttIdx] === this.h2) {
      ttMove = this.ttBestMove[ttIdx];
      if (!pvNode && this.ttDepth[ttIdx] >= depth) {
        const flag = this.ttFlag[ttIdx];
        const ttVal = scoreFromTT(this.ttScore[ttIdx], ply);
        if (flag === TT_EXACT) return ttVal;
        if (flag === TT_LOWER && ttVal >= beta) return ttVal;
        if (flag === TT_UPPER && ttVal <= alpha) return ttVal;
      }
    }

    const count = this.generateMovesAtPly(ply, false);
    if (count === 0) {
      return 0; // Stalemate draw
    }

    this.scoreMovesAtPly(ply, count, ttMove);

    const ownKingSq = this.turn === 'w' ? this.whiteKingSq : this.blackKingSq;
    const oppKingSq = this.turn === 'w' ? this.blackKingSq : this.whiteKingSq;
    const kingHasSafeForwardStep = hasSafeKingForwardStep(
      this.board,
      this.turn,
      ownKingSq,
      oppKingSq
    );

    const origAlpha = alpha;
    let bestScore = -SEARCH_INF;
    let bestMove = 0;

    for (let i = 0; i < count; i++) {
      const m = this.pickNextMove(ply, i, count);
      const from = unpackMoveFrom(m);
      const piece = unpackMovePiece(m);
      const to = unpackMoveTo(m);
      const captured = unpackMoveCaptured(m);

      // Immediate Black Rank-8 finish
      if (this.turn === 'b' && !this.whiteOnEighth && piece === WK && to >= 56) {
        const winScore = winScoreAtPly(ply + 1);
        this.pvTable[ply][ply] = m;
        this.pvLength[ply] = ply + 1;
        this.ttKey1[ttIdx] = this.h1;
        this.ttKey2[ttIdx] = this.h2;
        this.ttScore[ttIdx] = scoreToTT(winScore, ply);
        this.ttDepth[ttIdx] = depth;
        this.ttFlag[ttIdx] = TT_EXACT;
        this.ttBestMove[ttIdx] = m;
        return winScore;
      }

      const { clearsKingForward, shieldsKingForward } = checkKingPathInteraction(
        from,
        to,
        piece,
        ownKingSq
      );
      const isPassiveShuffle =
        kingHasSafeForwardStep &&
        piece !== WK &&
        captured === 0 &&
        !clearsKingForward &&
        !shieldsKingForward &&
        (to >> 3) < 6;

      const undo = this.makeMove(m);

      let score: number;
      if (i === 0) {
        score = -this.alphaBeta(depth - 1, ply + 1, -beta, -alpha, pvNode);
      } else {
        // Principal Variation Search (PVS) with mild LMR on late quiet moves
        const reduce =
          depth >= 3 && i >= 4 && captured === 0 && piece !== WK ? 1 : 0;
        score = -this.alphaBeta(depth - 1 - reduce, ply + 1, -alpha - 1, -alpha, false);
        if (score > alpha && (reduce > 0 || score < beta)) {
          score = -this.alphaBeta(depth - 1, ply + 1, -beta, -alpha, pvNode);
        }
      }

      this.unmakeMove(m, undo);
      if (this.aborted) return 0;

      // Penalize passive non-King shuffling (-35 cp/ply) when safe forward King step exists
      if (isPassiveShuffle && Math.abs(score) <= WIN_THRESHOLD) {
        score -= 35;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;

        if (score > alpha) {
          alpha = score;

          // Update triangular PV
          this.pvTable[ply][ply] = m;
          const childLen = this.pvLength[ply + 1];
          for (let j = ply + 1; j < childLen; j++) {
            this.pvTable[ply][j] = this.pvTable[ply + 1][j];
          }
          this.pvLength[ply] = childLen;

          if (alpha >= beta) {
            if (captured === 0) {
              if (this.killers1[ply] !== m) {
                this.killers2[ply] = this.killers1[ply];
                this.killers1[ply] = m;
              }
              const signedPiece = this.turn === 'w' ? piece : -piece;
              const hIdx = (signedPiece + 6) * 64 + to;
              this.historyHeuristic[hIdx] = Math.min(
                400_000,
                this.historyHeuristic[hIdx] + depth * depth * 16
              );
            }
            break;
          }
        }
      }
    }

    // Store in TT
    const flag =
      bestScore <= origAlpha
        ? TT_UPPER
        : bestScore >= beta
          ? TT_LOWER
          : TT_EXACT;
    this.ttKey1[ttIdx] = this.h1;
    this.ttKey2[ttIdx] = this.h2;
    this.ttScore[ttIdx] = scoreToTT(bestScore, ply);
    this.ttDepth[ttIdx] = depth;
    this.ttFlag[ttIdx] = flag;
    if (bestMove !== 0) {
      this.ttBestMove[ttIdx] = bestMove;
    }

    return bestScore;
  }

  search(fen: string, options: RacingKingsSearchOptions): RacingKingsSearchOutput {
    const startTs = performance.now();
    const hardCapMs = Math.min(
      HARD_WATCHDOG_MS,
      Math.max(100, options.hardCapMs ?? HARD_WATCHDOG_MS)
    );
    const softBudgetMs = Math.min(
      hardCapMs - 80,
      Math.max(50, options.softBudgetMs ?? MAIN_SEARCH_BUDGET_MS)
    );
    this.softDeadlineTs = startTs + softBudgetMs;
    this.hardDeadlineTs = startTs + hardCapMs;
    this.nodes = 0;
    this.aborted = false;
    this.killers1.fill(0);
    this.killers2.fill(0);

    const state = parseRacingKingsFen(fen, options.whiteOnEighth);
    this.loadState(state, options.historyFens);
    const evalBreakdown = evaluateRacingKingsPosition(state);
    const status = getRacingKingsStatus(fen, state.whiteOnEighth);
    const isUserTurn = state.turn === options.userColor;
    const sign = state.turn === options.userColor ? 1 : -1;

    if (!isUserTurn) {
      // Strictly NEVER calculate or suggest moves on the opponent's turn
      return {
        depth: 0,
        nodes: 0,
        elapsedMs: Math.round(performance.now() - startTs),
        evalCpForUser: evalBreakdown.scoreSideToMoveCp * sign,
        winInPliesForUser: null,
        pvLines: [],
        bestMove: null,
        pureBestMove: null,
        evalBreakdown,
      };
    }

    if (status.isGameOver) {
      const terminalCp =
        status.winner === options.userColor
          ? RACING_KINGS_WIN_SCORE
          : status.winner !== null
            ? -RACING_KINGS_WIN_SCORE
            : 0;
      return {
        depth: 0,
        nodes: 0,
        elapsedMs: Math.round(performance.now() - startTs),
        evalCpForUser: terminalCp,
        winInPliesForUser: status.winner !== null ? 0 : null,
        pvLines: [],
        bestMove: null,
        pureBestMove: null,
        evalBreakdown,
      };
    }

    const rootCount = this.generateMovesAtPly(0, false);
    if (rootCount === 0) {
      return {
        depth: 0,
        nodes: 0,
        elapsedMs: Math.round(performance.now() - startTs),
        evalCpForUser: 0,
        winInPliesForUser: null,
        pvLines: [],
        bestMove: null,
        pureBestMove: null,
        evalBreakdown,
      };
    }

    const rootMoves = Array.from(this.moveLists[0].slice(0, rootCount));
    const rootFastMoves = rootMoves.map(packedToFastMove);

    // Special fast path when White is already on Rank 8 and Black must equalize
    if (state.whiteOnEighth && state.turn === 'b') {
      const ranked = rootMoves.map((m, idx) => {
        const landsEighth = unpackMovePiece(m) === WK && unpackMoveTo(m) >= 56;
        const score = landsEighth ? 0 : -winScoreAtPly(1);
        return { move: m, fast: rootFastMoves[idx], score, pv: [m] };
      });
      ranked.sort((a, b) => b.score - a.score);
      const topScoreForUser = ranked[0].score * sign;
      const pvLines = isUserTurn
        ? ranked.slice(0, 4).map((entry, i) => {
            const pub = fastMoveToRacingKingsMove(entry.fast, state.turn, rootFastMoves);
            return {
              multipv: i + 1,
              depth: 1,
              evalCpForUser: entry.score * sign,
              mateInForUser:
                Math.abs(entry.score) > WIN_THRESHOLD
                  ? winPliesFromScore(entry.score) *
                    (entry.score * sign > 0 ? 1 : -1)
                  : null,
              sanLine: [pub.san],
              uciLine: [pub.uci],
            };
          })
        : [];
      const pureBestMove =
        isUserTurn && pvLines[0]
          ? buildRacingKingsBestMovePayload(
              fen,
              state,
              pvLines[0],
              'pure_engine',
              'Forced Equalizer defense: lands King on Rank 8 to force a Draw.',
              evalBreakdown
            )
          : null;
      return {
        depth: 1,
        nodes: 1,
        elapsedMs: Math.round(performance.now() - startTs),
        evalCpForUser: topScoreForUser,
        winInPliesForUser: null,
        pvLines,
        bestMove: pureBestMove,
        pureBestMove,
        evalBreakdown,
      };
    }

    // Score root moves initially for depth 1 ordering
    this.scoreMovesAtPly(0, rootCount, 0);
    const orderedInitial: Array<{ move: number; initScore: number }> = [];
    for (let i = 0; i < rootCount; i++) {
      orderedInitial.push({ move: this.moveLists[0][i], initScore: this.moveScores[0][i] });
    }
    orderedInitial.sort((a, b) => b.initScore - a.initScore);

    interface RootCandidate {
      move: number;
      score: number;
      pv: number[];
      depth: number;
    }

    let currentOrder = orderedInitial.map((x) => x.move);
    let completedCandidates: RootCandidate[] = [];
    let completedDepth = 0;

    const maxDepth = options.maxDepth ?? 16;
    const requestedMultiPv = isUserTurn ? Math.min(options.multiPvCount ?? 4, rootCount) : 1;

    for (let depth = 1; depth <= maxDepth; depth++) {
      const elapsedSoFar = performance.now() - startTs;
      if (depth > 1 && elapsedSoFar >= softBudgetMs * 0.68) {
        break;
      }

      const depthResults: RootCandidate[] = [];
      const usedMoves = new Set<number>();

      // Multi-PV outer pass for top `requestedMultiPv` distinct root moves
      for (let pvIdx = 0; pvIdx < requestedMultiPv; pvIdx++) {
        if (performance.now() >= this.hardDeadlineTs) {
          this.aborted = true;
          break;
        }

        let alpha = -SEARCH_INF;
        const beta = SEARCH_INF;
        let bestInPass: RootCandidate | null = null;

        for (let i = 0; i < currentOrder.length; i++) {
          const m = currentOrder[i];
          if (usedMoves.has(m)) continue;

          const piece = unpackMovePiece(m);
          const to = unpackMoveTo(m);

          if (state.turn === 'b' && !state.whiteOnEighth && piece === WK && to >= 56) {
            const winScore = winScoreAtPly(1);
            if (!bestInPass || winScore > bestInPass.score) {
              bestInPass = { move: m, score: winScore, pv: [m], depth };
              alpha = Math.max(alpha, winScore);
            }
            continue;
          }

          const undo = this.makeMove(m);
          let score: number;
          if (!bestInPass) {
            score = -this.alphaBeta(depth - 1, 1, -beta, -alpha, true);
          } else {
            score = -this.alphaBeta(depth - 1, 1, -alpha - 1, -alpha, false);
            if (!this.aborted && score > alpha) {
              score = -this.alphaBeta(depth - 1, 1, -beta, -alpha, true);
            }
          }
          this.unmakeMove(m, undo);

          if (this.aborted) break;

          if (!bestInPass || score > bestInPass.score) {
            const pv: number[] = [m];
            const childLen = this.pvLength[1];
            for (let j = 1; j < childLen; j++) {
              pv.push(this.pvTable[1][j]);
            }
            bestInPass = { move: m, score, pv, depth };
            if (score > alpha) alpha = score;
          }
        }

        if (this.aborted) break;
        if (bestInPass) {
          usedMoves.add(bestInPass.move);
          depthResults.push(bestInPass);
        }
      }

      if (this.aborted || depthResults.length === 0) {
        break;
      }

      depthResults.sort((a, b) => b.score - a.score);
      completedCandidates = depthResults;
      completedDepth = depth;

      // Reorder next iteration: completed PV moves first, then remaining moves
      const remaining = currentOrder.filter((m) => !usedMoves.has(m));
      currentOrder = [...depthResults.map((r) => r.move), ...remaining];

      // If PV1 is an unstoppable forced win in <= depth plies, no need to search deeper
      if (depthResults[0].score > WIN_THRESHOLD) {
        const winPlies = winPliesFromScore(depthResults[0].score);
        if (winPlies <= depth) break;
      }
    }

    // Fallback if somehow aborted at depth 1 (practically impossible since depth 1 < 2ms)
    if (completedCandidates.length === 0) {
      const m = currentOrder[0];
      completedCandidates = [{ move: m, score: evalBreakdown.scoreSideToMoveCp, pv: [m], depth: 1 }];
      completedDepth = 1;
    }

    const topScoreForUser = completedCandidates[0].score * sign;
    const winPliesForUser =
      Math.abs(completedCandidates[0].score) > WIN_THRESHOLD
        ? winPliesFromScore(completedCandidates[0].score) *
          (topScoreForUser > 0 ? 1 : -1)
        : null;

    const pvLines: EnginePvLine[] = isUserTurn
      ? completedCandidates.map((cand, idx) => {
          const uciLine = cand.pv.slice(0, 6).map(packedToUci);
          const sanLine = racingKingsUciLineToSan(fen, uciLine, state.whiteOnEighth);
          const scoreUser = cand.score * sign;
          const mateInUser =
            Math.abs(cand.score) > WIN_THRESHOLD
              ? winPliesFromScore(cand.score) *
                (scoreUser > 0 ? 1 : -1)
              : null;
          return {
            multipv: idx + 1,
            depth: cand.depth,
            evalCpForUser: scoreUser,
            mateInForUser: mateInUser,
            sanLine,
            uciLine,
          };
        })
      : [];

    let pureBestMove: EngineBestMove | null = null;
    let bestMove: EngineBestMove | null = null;

    if (isUserTurn && pvLines.length > 0) {
      pureBestMove = buildRacingKingsBestMovePayload(
        fen,
        state,
        pvLines[0],
        'pure_engine',
        `Racing Kings Depth ${completedDepth} PV #1 line.`,
        evalBreakdown
      );

      const plyCount =
        options.plyCount ?? (state.fullmoveNumber - 1) * 2 + (state.turn === 'b' ? 1 : 0);
      const selected = selectRacingKingsOpeningVarietyMove(
        pvLines,
        state,
        plyCount,
        options.userColor,
        options.playstyleMode ?? 'humanized',
        evalBreakdown,
        options.rng
      );

      if (selected) {
        bestMove = buildRacingKingsBestMovePayload(
          fen,
          state,
          selected.selectedPv,
          selected.strategy,
          selected.rationale,
          evalBreakdown
        );
      } else {
        bestMove = pureBestMove;
      }
    }

    return {
      depth: completedDepth,
      nodes: this.nodes,
      elapsedMs: Math.round(performance.now() - startTs),
      evalCpForUser: topScoreForUser,
      winInPliesForUser: winPliesForUser,
      pvLines,
      bestMove,
      pureBestMove,
      evalBreakdown,
    };
  }
}

export function racingKingsUciLineToSan(
  fen: string,
  uciLine: string[],
  whiteOnEighth?: boolean
): string[] {
  const sans: string[] = [];
  let curFen = fen;
  let curW8 = whiteOnEighth;

  for (const uci of uciLine) {
    if (uci.length < 4) break;
    try {
      const state = parseRacingKingsFen(curFen, curW8);
      const fastMoves = getRacingKingsLegalMovesFast(state);
      const match = fastMoves.find((fm) => {
        const pub = fastMoveToRacingKingsMove(fm, state.turn, fastMoves);
        return pub.uci === uci;
      });
      if (!match) break;
      const pub = fastMoveToRacingKingsMove(match, state.turn, fastMoves);
      sans.push(pub.san);

      // Advance position
      const fromSq = idxToSquare(match.from);
      const toSq = idxToSquare(match.to);
      const next = parseRacingKingsFen(curFen, curW8);
      const moved = next.board[match.from];
      next.board[match.from] = 0;
      next.board[match.to] =
        match.promotion > 0
          ? next.turn === 'w'
            ? match.promotion
            : -match.promotion
          : moved;
      if (match.piece === WK) {
        if (next.turn === 'w') next.whiteKingSq = match.to;
        else next.blackKingSq = match.to;
      }
      const nextW8 = next.turn === 'w' && match.piece === WK && match.to >= 56;
      next.turn = next.turn === 'w' ? 'b' : 'w';
      curW8 = nextW8;
      void fromSq;
      void toSq;
      // Build minimal FEN
      const ranks: string[] = [];
      const mapChar: Record<number, string> = {
        [WP]: 'P',
        [WN]: 'N',
        [WB]: 'B',
        [WR]: 'R',
        [WQ]: 'Q',
        [WK]: 'K',
        [BP]: 'p',
        [BN]: 'n',
        [BB]: 'b',
        [BR]: 'r',
        [BQ]: 'q',
        [BK]: 'k',
      };
      for (let r = 7; r >= 0; r--) {
        let row = '';
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const c = next.board[(r << 3) | f];
          if (c === 0) empty++;
          else {
            if (empty > 0) {
              row += String(empty);
              empty = 0;
            }
            row += mapChar[c];
          }
        }
        if (empty > 0) row += String(empty);
        ranks.push(row);
      }
      curFen = `${ranks.join('/')} ${next.turn} - - 0 1`;
    } catch {
      break;
    }
  }
  return sans;
}

/**
 * Light early-move variety (plies 1–8) when multiple candidate moves preserve a clear
 * advantage, locking strictly onto #1 whenever a race or blockade is sharp.
 */
export function selectRacingKingsOpeningVarietyMove(
  pvLines: EnginePvLine[],
  state: RacingKingsBoardState,
  plyCount: number,
  userColor: Color,
  playstyleMode: EnginePlaystyleMode,
  evalBreakdown: RacingKingsEvalBreakdown,
  rng: () => number = Math.random
): {
  selectedPv: EnginePvLine;
  strategy: EngineBestMove['strategy'];
  rationale: string;
} | null {
  const pv1 = pvLines[0];
  if (!pv1 || pv1.uciLine.length === 0) return null;

  if (playstyleMode === 'pure') {
    return {
      selectedPv: pv1,
      strategy: 'pure_engine',
      rationale: 'Pure Max-Speed Racing Kings engine PV #1.',
    };
  }

  // Only vary on plies 1–8 (plyCount < 8)
  if (plyCount >= 8) {
    return {
      selectedPv: pv1,
      strategy: 'guardrail_pv1',
      rationale: 'Race sprint conversion (Ply 9+): locked strictly onto PV #1.',
    };
  }

  // Lock onto #1 on forced win / sharp race / close-to-Rank-8 sprint / large gap
  if (pv1.mateInForUser !== null) {
    return {
      selectedPv: pv1,
      strategy: 'guardrail_pv1',
      rationale: 'Forced Rank 8 finish/equalizer sequence: locked onto PV #1.',
    };
  }

  const userSafeSteps =
    userColor === 'w' ? evalBreakdown.whiteSafeSteps : evalBreakdown.blackSafeSteps;
  const oppSafeSteps =
    userColor === 'w' ? evalBreakdown.blackSafeSteps : evalBreakdown.whiteSafeSteps;

  if (userSafeSteps <= 3 || oppSafeSteps <= 3) {
    return {
      selectedPv: pv1,
      strategy: 'guardrail_pv1',
      rationale: 'Sharp Rank 8 sprint race active: locked strictly onto PV #1.',
    };
  }

  // Disable early-ply randomization whenever PV #1 advances King's rank or reduces shortestSafeKingPath
  const pv1Uci = pv1.uciLine[0];
  if (pv1Uci.length >= 4) {
    const fromIdx = squareToIdx(pv1Uci.slice(0, 2) as Parameters<typeof squareToIdx>[0]);
    const toIdx = squareToIdx(pv1Uci.slice(2, 4) as Parameters<typeof squareToIdx>[0]);
    const movedAbs = Math.abs(state.board[fromIdx]);
    if (movedAbs === WK && (toIdx >> 3) > (fromIdx >> 3)) {
      return {
        selectedPv: pv1,
        strategy: 'guardrail_pv1',
        rationale: 'King advances rank: randomization disabled, locked onto PV #1.',
      };
    }

    // Check if PV #1 strictly reduces shortestSafeKingPath
    const nextBoard = new Int8Array(state.board);
    nextBoard[toIdx] = nextBoard[fromIdx];
    nextBoard[fromIdx] = 0;
    const postPath = computeShortestSafeKingPath(nextBoard, userColor);
    if (postPath.safeSteps < userSafeSteps) {
      return {
        selectedPv: pv1,
        strategy: 'guardrail_pv1',
        rationale: 'Reduces King safe path to Rank 8: locked strictly onto PV #1.',
      };
    }
  }

  const pv1Eval = pv1.evalCpForUser;
  if (pv1Eval === null || pv1Eval < -20) {
    return {
      selectedPv: pv1,
      strategy: 'guardrail_pv1',
      rationale: 'Fighting for initiative/defense: locked onto PV #1.',
    };
  }

  const pv2 = pvLines[1];
  if (!pv2 || pv2.evalCpForUser === null || pv1Eval - pv2.evalCpForUser > 30) {
    return {
      selectedPv: pv1,
      strategy: 'guardrail_pv1',
      rationale: 'Clear best opening/blockade move: locked onto PV #1.',
    };
  }

  const pool = pvLines.slice(1, 3).filter((cand) => {
    if (cand.uciLine.length === 0 || cand.mateInForUser !== null) return false;
    if (cand.evalCpForUser === null) return false;
    const drop = pv1Eval - cand.evalCpForUser;
    if (drop < 0 || drop > 30) return false;
    // Preserve clear winning lead if already ahead, or keep solid equality
    if (pv1Eval >= 120 && cand.evalCpForUser < 100) return false;
    if (cand.evalCpForUser < -25) return false;
    return true;
  });

  const roll = rng();
  if (pool.length > 0 && roll < 0.38) {
    const pick = pool.length >= 2 && roll > 0.25 ? pool[1] : pool[0];
    const drop = pv1Eval - (pick.evalCpForUser ?? pv1Eval);
    return {
      selectedPv: pick,
      strategy: 'opening_irregular',
      rationale: `Early-ply variety (PV #${pick.multipv}, ${drop} cp from #1) preserving strong race line.`,
    };
  }

  return {
    selectedPv: pv1,
    strategy: 'guardrail_pv1',
    rationale: 'Optimal opening sprint / Rank 7-8 control line (PV #1).',
  };
}

function buildRacingKingsBestMovePayload(
  fen: string,
  preState: RacingKingsBoardState,
  pvLine: EnginePvLine,
  strategy: EngineBestMove['strategy'],
  rationale: string,
  preBreakdown: RacingKingsEvalBreakdown
): EngineBestMove | null {
  const uci = pvLine.uciLine[0];
  if (!uci || uci.length < 4) return null;

  const fastMoves = getRacingKingsLegalMovesFast(preState);
  const matchedFast = fastMoves.find((fm) => {
    const pub = fastMoveToRacingKingsMove(fm, preState.turn, fastMoves);
    return pub.uci === uci;
  });
  if (!matchedFast) return null;

  const moveDetail = fastMoveToRacingKingsMove(matchedFast, preState.turn, fastMoves);
  const purposes = explainRacingKingsMovePurpose(
    fen,
    moveDetail.uci,
    preState.turn,
    preBreakdown,
    pvLine.mateInForUser
  );

  return {
    uci: moveDetail.uci,
    san: moveDetail.san,
    from: moveDetail.from,
    to: moveDetail.to,
    purposes,
    chosenMultiPv: pvLine.multipv,
    strategy,
    rationale,
  };
}

export function explainRacingKingsMovePurpose(
  fen: string,
  uci: string,
  userColor: Color,
  preBreakdown?: RacingKingsEvalBreakdown,
  winInPlies?: number | null
): string[] {
  const preState = parseRacingKingsFen(fen);
  const preEval = preBreakdown ?? evaluateRacingKingsPosition(preState);
  const fastMoves = getRacingKingsLegalMovesFast(preState);
  const matched = fastMoves.find((fm) => {
    const pub = fastMoveToRacingKingsMove(fm, preState.turn, fastMoves);
    return pub.uci === uci;
  });

  if (!matched) return ['Advances your Racing Kings position cleanly.'];
  const pub = fastMoveToRacingKingsMove(matched, preState.turn, fastMoves);
  const oppColor: Color = userColor === 'w' ? 'b' : 'w';

  // Compute post-move board
  const postState = parseRacingKingsFen(fen);
  const moved = postState.board[matched.from];
  postState.board[matched.from] = 0;
  postState.board[matched.to] = moved;
  if (matched.piece === WK) {
    if (userColor === 'w') postState.whiteKingSq = matched.to;
    else postState.blackKingSq = matched.to;
  }
  postState.turn = oppColor;
  postState.whiteOnEighth =
    userColor === 'w' && matched.piece === WK && matched.to >= 56;
  const postEval = evaluateRacingKingsPosition(postState);

  const preUserSteps =
    userColor === 'w' ? preEval.whiteSafeSteps : preEval.blackSafeSteps;
  const postUserSteps =
    userColor === 'w' ? postEval.whiteSafeSteps : postEval.blackSafeSteps;
  const preOppSteps =
    userColor === 'w' ? preEval.blackSafeSteps : preEval.whiteSafeSteps;
  const postOppSteps =
    userColor === 'w' ? postEval.blackSafeSteps : postEval.whiteSafeSteps;
  const preCtrl8 =
    userColor === 'w' ? preEval.whiteRank8Control : preEval.blackRank8Control;
  const postCtrl8 =
    userColor === 'w' ? postEval.whiteRank8Control : postEval.blackRank8Control;
  const preCtrl7 =
    userColor === 'w' ? preEval.whiteRank7Control : preEval.blackRank7Control;
  const postCtrl7 =
    userColor === 'w' ? postEval.whiteRank7Control : postEval.blackRank7Control;

  const purposes: string[] = [];

  if (matched.piece === WK && matched.to >= 56) {
    if (preState.whiteOnEighth && userColor === 'b') {
      purposes.push(
        `Reaches Rank 8 (${pub.to}) immediately to claim the Equalizer Draw.`
      );
    } else {
      purposes.push(
        `Sprints the King onto the 8th Rank finish line (${pub.to}) to seal victory.`
      );
    }
  } else if (winInPlies !== null && winInPlies !== undefined && winInPlies > 0) {
    purposes.push(
      `Starts a forced Rank 8 victory sequence in ${Math.ceil(winInPlies / 2)} move${Math.ceil(winInPlies / 2) === 1 ? '' : 's'}.`
    );
  }

  if (matched.captured !== 0) {
    const capSym = (
      { 1: 'p', 2: 'n', 3: 'b', 4: 'r', 5: 'q', 6: 'k' } as Record<number, PieceSymbol>
    )[matched.captured];
    const capName = capSym ? PIECE_NAMES[capSym] : 'piece';
    if (postUserSteps < preUserSteps) {
      purposes.push(
        `Captures blocking ${capName} on ${pub.to}, cutting your King path to ${postUserSteps} step${postUserSteps === 1 ? '' : 's'}.`
      );
    } else {
      purposes.push(
        `Captures opponent ${capName} on ${pub.to} to weaken their Rank 7/8 defense.`
      );
    }
  }

  if (matched.piece === WK && matched.to < 56) {
    if (postUserSteps < preUserSteps && postUserSteps < 99) {
      purposes.push(
        `Advances King to ${pub.to} (${postUserSteps} safe step${postUserSteps === 1 ? '' : 's'} from Rank 8 vs opponent's ${postOppSteps === 99 ? 'blocked' : postOppSteps}).`
      );
    } else {
      purposes.push(
        `Repositions King safely to ${pub.to} to prepare the upward race to Rank 8.`
      );
    }
  }

  if (postOppSteps > preOppSteps && matched.piece !== WK) {
    purposes.push(
      postOppSteps >= 99
        ? `Erects a full Rank 7/8 red blockade wall that blocks the opponent's King from Rank 8.`
        : `Extends opponent's safe King distance from ${preOppSteps} to ${postOppSteps} steps.`
    );
  } else if (postCtrl8 > preCtrl8 || postCtrl7 > preCtrl7) {
    purposes.push(
      `Expands Rank 7/8 blockade control (${postCtrl8} Rank 8 + ${postCtrl7} Rank 7 squares guarded).`
    );
  }

  const preUserClear =
    userColor === 'w' ? preEval.whiteClearSteps : preEval.blackClearSteps;
  const postUserClear =
    userColor === 'w' ? postEval.whiteClearSteps : postEval.blackClearSteps;
  if (matched.piece !== WK && postUserClear < preUserClear) {
    purposes.push(`Clears your King's unobstructed sprint lane toward Rank 8.`);
  }

  if (purposes.length === 0) {
    purposes.push(
      `Activates ${PIECE_NAMES[pub.piece]} to ${pub.to} to coordinate Rank 7/8 pressure and King support.`
    );
  }

  return purposes.slice(0, 3);
}

/**
 * Browser/Test async client that runs Racing Kings search inside a dedicated Web Worker
 * (with a strict 1.6s search budget / 2.0s hard watchdog cap) and synchronous fallback in Node/SSR.
 */
export class RacingKingsWorkerClient {
  private worker: Worker | null = null;
  private ready = false;
  private initPromise: Promise<void> | null = null;
  private activeRunId = 0;
  private hardWatchdog: ReturnType<typeof setTimeout> | null = null;
  private fallbackSearcher: RacingKingsSearcher | null = null;
  private pendingResolve: (() => void) | null = null;
  private currentMeta: {
    fen: string;
    userColor: Color;
    turn: Color;
    startTs: number;
    onUpdate: (res: EngineAnalysisResult) => void;
    whiteOnEighth?: boolean;
  } | null = null;

  async init(): Promise<void> {
    if (this.ready) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<void>((resolve) => {
      if (typeof Worker !== 'undefined') {
        try {
          const worker = new Worker(
            new URL('./racingKingsWorker.ts', import.meta.url),
            { type: 'module' }
          );
          worker.onmessage = (ev) => {
            const payload = ev.data as {
              type: string;
              id?: number;
              output?: RacingKingsSearchOutput;
            };
            if (payload.type === 'result' && payload.id === this.activeRunId && payload.output) {
              this.finishWithOutput(payload.output);
            }
          };
          worker.onerror = () => {
            // Fall back smoothly to local searcher if worker fails to load
            worker.terminate();
            this.worker = null;
            if (!this.fallbackSearcher) this.fallbackSearcher = new RacingKingsSearcher();
          };
          this.worker = worker;
        } catch {
          this.fallbackSearcher = new RacingKingsSearcher();
        }
      } else {
        this.fallbackSearcher = new RacingKingsSearcher();
      }
      this.ready = true;
      resolve();
    });

    return this.initPromise;
  }

  private clearWatchdog(): void {
    if (this.hardWatchdog !== null) {
      clearTimeout(this.hardWatchdog);
      this.hardWatchdog = null;
    }
  }

  private finishWithOutput(output: RacingKingsSearchOutput, runId?: number): void {
    if (runId !== undefined && runId !== this.activeRunId) return;
    this.clearWatchdog();
    const meta = this.currentMeta;
    if (!meta) return;
    this.currentMeta = null;

    const isUserTurn = meta.turn === meta.userColor;
    if (!isUserTurn) {
      meta.onUpdate({
        fen: meta.fen,
        userColor: meta.userColor,
        turn: meta.turn,
        depth: 0,
        elapsedMs: 0,
        isSearching: false,
        multiThreaded: false,
        evalCpForUser: null,
        mateInForUser: null,
        bestMove: null,
        pureBestMove: null,
        opponentThreatMove: null,
        pvLines: [],
        engineName: 'racing_kings',
      });
      this.pendingResolve?.();
      this.pendingResolve = null;
      return;
    }

    meta.onUpdate({
      fen: meta.fen,
      userColor: meta.userColor,
      turn: meta.turn,
      depth: output.depth,
      elapsedMs: Math.min(HARD_WATCHDOG_MS, Math.max(1, output.elapsedMs)),
      isSearching: false,
      multiThreaded: false,
      evalCpForUser: output.evalCpForUser,
      mateInForUser: output.winInPliesForUser,
      bestMove: output.bestMove,
      pureBestMove: output.pureBestMove,
      opponentThreatMove: null,
      pvLines: output.pvLines,
      engineName: 'racing_kings',
    });

    this.pendingResolve?.();
    this.pendingResolve = null;
  }

  cancelActiveSearch(): void {
    this.clearWatchdog();
    this.activeRunId++;
    this.currentMeta = null;
    if (this.pendingResolve) {
      this.pendingResolve();
      this.pendingResolve = null;
    }
  }

  async analyzePosition(
    fen: string,
    userColor: Color,
    onUpdate: (result: EngineAnalysisResult) => void,
    options?: {
      playstyleMode?: EnginePlaystyleMode;
      whiteOnEighth?: boolean;
      plyCount?: number;
      historyFens?: string[];
    }
  ): Promise<void> {
    // Invalidate any in-flight search synchronously BEFORE awaiting init()
    this.cancelActiveSearch();
    const runId = this.activeRunId;

    const state = parseRacingKingsFen(fen, options?.whiteOnEighth);
    const status = getRacingKingsStatus(fen, state.whiteOnEighth);

    if (status.isGameOver) {
      onUpdate({
        fen,
        userColor,
        turn: state.turn,
        depth: 0,
        elapsedMs: 0,
        isSearching: false,
        multiThreaded: false,
        evalCpForUser:
          status.winner === userColor
            ? RACING_KINGS_WIN_SCORE
            : status.winner !== null
              ? -RACING_KINGS_WIN_SCORE
              : 0,
        mateInForUser: status.winner !== null ? 0 : null,
        bestMove: null,
        pureBestMove: null,
        opponentThreatMove: null,
        pvLines: [],
        engineName: 'racing_kings',
      });
      return;
    }

    const isUserTurn = state.turn === userColor;
    if (!isUserTurn) {
      // Strict Single-Side Isolation: never search or recommend moves on opponent's turn
      const evalBreakdown = evaluateRacingKingsPosition(state);
      onUpdate({
        fen,
        userColor,
        turn: state.turn,
        depth: 0,
        elapsedMs: 0,
        isSearching: false,
        multiThreaded: false,
        evalCpForUser: -evalBreakdown.scoreSideToMoveCp,
        mateInForUser: null,
        bestMove: null,
        pureBestMove: null,
        opponentThreatMove: null,
        pvLines: [],
        engineName: 'racing_kings',
      });
      return;
    }

    await this.init();
    if (this.activeRunId !== runId) return;

    const startTs = performance.now();

    this.currentMeta = {
      fen,
      userColor,
      turn: state.turn,
      startTs,
      onUpdate,
      whiteOnEighth: state.whiteOnEighth,
    };

    // Emit searching snapshot immediately with null bestMove (zero flicker)
    onUpdate({
      fen,
      userColor,
      turn: state.turn,
      depth: 0,
      elapsedMs: 0,
      isSearching: true,
      multiThreaded: false,
      evalCpForUser: null,
      mateInForUser: null,
      bestMove: null,
      pureBestMove: null,
      opponentThreatMove: null,
      pvLines: [],
      engineName: 'racing_kings',
    });

    const softBudgetMs = MAIN_SEARCH_BUDGET_MS;
    const hardCapMs = HARD_WATCHDOG_MS;

    return new Promise<void>((resolve) => {
      this.pendingResolve = resolve;

      // 1.2-second hard watchdog safety cap for 3+2 Blitz
      this.hardWatchdog = setTimeout(() => {
        if (this.activeRunId !== runId || !this.currentMeta) return;
        const searcher = this.fallbackSearcher ?? new RacingKingsSearcher();
        this.fallbackSearcher = searcher;
        const quickOut = searcher.search(fen, {
          userColor,
          softBudgetMs: 60,
          hardCapMs: 90,
          maxDepth: 2,
          playstyleMode: options?.playstyleMode,
          whiteOnEighth: state.whiteOnEighth,
          plyCount: options?.plyCount,
          historyFens: options?.historyFens,
        });
        this.finishWithOutput(
          {
            ...quickOut,
            elapsedMs: Math.round(performance.now() - startTs),
          },
          runId
        );
      }, hardCapMs);

      if (this.worker) {
        this.worker.postMessage({
          type: 'analyze',
          id: runId,
          fen,
          options: {
            userColor,
            softBudgetMs,
            hardCapMs: hardCapMs - 80,
            playstyleMode: options?.playstyleMode ?? 'humanized',
            whiteOnEighth: state.whiteOnEighth,
            plyCount: options?.plyCount,
            historyFens: options?.historyFens,
          },
        });
      } else {
        setTimeout(() => {
          if (this.activeRunId !== runId || !this.currentMeta) return;
          if (!this.fallbackSearcher) this.fallbackSearcher = new RacingKingsSearcher();
          const out = this.fallbackSearcher.search(fen, {
            userColor,
            softBudgetMs,
            hardCapMs: hardCapMs - 80,
            playstyleMode: options?.playstyleMode ?? 'humanized',
            whiteOnEighth: state.whiteOnEighth,
            plyCount: options?.plyCount,
            historyFens: options?.historyFens,
          });
          this.finishWithOutput(out, runId);
        }, 0);
      }
    });
  }

  dispose(): void {
    this.clearWatchdog();
    this.activeRunId++;
    this.currentMeta = null;
    if (this.pendingResolve) {
      this.pendingResolve();
      this.pendingResolve = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
  }
}
