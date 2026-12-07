import type { Color, PieceSymbol, Square } from 'chess.js';

export type GameVariant = 'racing_kings' | 'standard';

export const RACING_KINGS_INITIAL_FEN = '8/8/8/8/8/8/krbnNBRK/qrbnNBRQ w - - 0 1';
export const STANDARD_INITIAL_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export type RacingKingsGameStatus =
  | 'ongoing'
  | 'white_win'
  | 'black_win'
  | 'equalizer_draw'
  | 'stalemate'
  | 'fifty_move_draw';

export interface RacingKingsMove {
  from: Square;
  to: Square;
  piece: PieceSymbol;
  color: Color;
  captured?: PieceSymbol;
  promotion?: PieceSymbol;
  san: string;
  uci: string;
  landsKingOnEighth: boolean;
}

export interface RacingKingsBoardState {
  board: Int8Array; // 64 squares: sq = rank * 8 + file, rank 0 = Rank 1, rank 7 = Rank 8
  turn: Color;
  halfmoveClock: number;
  fullmoveNumber: number;
  whiteKingSq: number;
  blackKingSq: number;
  whiteOnEighth: boolean;
}

export interface FastMove {
  from: number;
  to: number;
  piece: number; // positive 1..6
  captured: number; // positive 0..6
  promotion: number; // 0 or 2..5
}

export interface RacingKingsStatusSummary {
  status: RacingKingsGameStatus;
  winner: Color | null;
  isGameOver: boolean;
  isDraw: boolean;
  whiteOnEighth: boolean;
  blackCanEqualize: boolean;
  turn: Color;
}

export interface RacingKingsApplyResult extends RacingKingsStatusSummary {
  fen: string;
  move: RacingKingsMove;
  halfmoveClock: number;
  fullmoveNumber: number;
}

export interface KingPathResult {
  safeSteps: number; // min steps avoiding enemy-attacked squares
  clearLaneSteps: number; // min steps avoiding enemy-attacked AND own pieces
  safeNextSquares: number[];
}

export const EMPTY = 0;
export const WP = 1;
export const WN = 2;
export const WB = 3;
export const WR = 4;
export const WQ = 5;
export const WK = 6;
export const BP = -1;
export const BN = -2;
export const BB = -3;
export const BR = -4;
export const BQ = -5;
export const BK = -6;

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const PIECE_TYPE_SYMBOLS: Record<number, PieceSymbol> = {
  1: 'p',
  2: 'n',
  3: 'b',
  4: 'r',
  5: 'q',
  6: 'k',
};

const CHAR_TO_PIECE: Record<string, number> = {
  P: WP,
  N: WN,
  B: WB,
  R: WR,
  Q: WQ,
  K: WK,
  p: BP,
  n: BN,
  b: BB,
  r: BR,
  q: BQ,
  k: BK,
};

const PIECE_TO_CHAR: Record<number, string> = {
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

const KNIGHT_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];

// Precomputed step tables for speed
export const KNIGHT_ATTACKS: ReadonlyArray<Uint8Array> = Array.from({ length: 64 }, (_, sq) => {
  const f = sq & 7;
  const r = sq >> 3;
  const list: number[] = [];
  for (const [df, dr] of KNIGHT_DELTAS) {
    const nf = f + df;
    const nr = r + dr;
    if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      list.push((nr << 3) | nf);
    }
  }
  return Uint8Array.from(list);
});

export const KING_ATTACKS: ReadonlyArray<Uint8Array> = Array.from({ length: 64 }, (_, sq) => {
  const f = sq & 7;
  const r = sq >> 3;
  const list: number[] = [];
  for (const [df, dr] of ALL_DIRS) {
    const nf = f + df;
    const nr = r + dr;
    if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      list.push((nr << 3) | nf);
    }
  }
  return Uint8Array.from(list);
});

export function squareToIdx(sq: Square): number {
  const f = sq.charCodeAt(0) - 97;
  const r = Number(sq[1]) - 1;
  return (r << 3) | f;
}

export function idxToSquare(idx: number): Square {
  return `${FILES[idx & 7]}${(idx >> 3) + 1}` as Square;
}

export function symbolToPieceCode(type: PieceSymbol, color: Color): number {
  const sign = color === 'w' ? 1 : -1;
  switch (type) {
    case 'p':
      return sign * 1;
    case 'n':
      return sign * 2;
    case 'b':
      return sign * 3;
    case 'r':
      return sign * 4;
    case 'q':
      return sign * 5;
    case 'k':
      return sign * 6;
  }
}

export function pieceCodeToInfo(
  code: number
): { color: Color; type: PieceSymbol } | null {
  if (code === 0) return null;
  const type = PIECE_TYPE_SYMBOLS[Math.abs(code)];
  if (!type) return null;
  return { color: code > 0 ? 'w' : 'b', type };
}

export function parseRacingKingsFen(
  fen: string,
  whiteOnEighthOverride?: boolean
): RacingKingsBoardState {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) {
    throw new Error(`Invalid FEN: ${fen}`);
  }
  const [placement, turnStr, , , halfmoveStr = '0', fullmoveStr = '1'] = parts;
  const ranks = placement.split('/');
  if (ranks.length !== 8) {
    throw new Error(`Invalid FEN rank count: ${fen}`);
  }

  const board = new Int8Array(64);
  let whiteKingSq = -1;
  let blackKingSq = -1;

  for (let fenRankIdx = 0; fenRankIdx < 8; fenRankIdx++) {
    const rank = 7 - fenRankIdx; // rank 7 is Rank 8
    const rowStr = ranks[fenRankIdx];
    let file = 0;
    for (let i = 0; i < rowStr.length; i++) {
      const ch = rowStr[i];
      if (ch >= '1' && ch <= '8') {
        file += Number(ch);
      } else {
        const piece = CHAR_TO_PIECE[ch];
        if (!piece || file >= 8) {
          throw new Error(`Invalid FEN piece '${ch}' in ${fen}`);
        }
        const sq = (rank << 3) | file;
        board[sq] = piece;
        if (piece === WK) whiteKingSq = sq;
        if (piece === BK) blackKingSq = sq;
        file++;
      }
    }
    if (file !== 8) {
      throw new Error(`Invalid FEN row width in ${fen}`);
    }
  }

  const turn: Color = turnStr === 'b' ? 'b' : 'w';
  const halfmoveClock = Math.max(0, Number.parseInt(halfmoveStr, 10) || 0);
  const fullmoveNumber = Math.max(1, Number.parseInt(fullmoveStr, 10) || 1);

  const inferredWhiteOnEighth =
    turn === 'b' && whiteKingSq >= 56 && whiteKingSq <= 63;
  const whiteOnEighth =
    whiteOnEighthOverride !== undefined ? whiteOnEighthOverride : inferredWhiteOnEighth;

  return {
    board,
    turn,
    halfmoveClock,
    fullmoveNumber,
    whiteKingSq,
    blackKingSq,
    whiteOnEighth,
  };
}

export function serializeRacingKingsFen(state: RacingKingsBoardState): string {
  const rankStrings: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '';
    let emptyRun = 0;
    for (let file = 0; file < 8; file++) {
      const piece = state.board[(rank << 3) | file];
      if (piece === 0) {
        emptyRun++;
      } else {
        if (emptyRun > 0) {
          row += String(emptyRun);
          emptyRun = 0;
        }
        row += PIECE_TO_CHAR[piece];
      }
    }
    if (emptyRun > 0) {
      row += String(emptyRun);
    }
    rankStrings.push(row);
  }
  return `${rankStrings.join('/')} ${state.turn} - - ${state.halfmoveClock} ${state.fullmoveNumber}`;
}

export function cloneBoardState(state: RacingKingsBoardState): RacingKingsBoardState {
  return {
    board: new Int8Array(state.board),
    turn: state.turn,
    halfmoveClock: state.halfmoveClock,
    fullmoveNumber: state.fullmoveNumber,
    whiteKingSq: state.whiteKingSq,
    blackKingSq: state.blackKingSq,
    whiteOnEighth: state.whiteOnEighth,
  };
}

/**
 * Checks whether square `sq` is attacked by any piece belonging to `attackerColor`.
 */
export function isSquareAttackedBy(
  board: Int8Array,
  sq: number,
  attackerColor: Color
): boolean {
  if (sq < 0 || sq >= 64) return false;
  const sign = attackerColor === 'w' ? 1 : -1;
  const enemyKnight = sign * WN;
  const enemyKing = sign * WK;
  const enemyBishop = sign * WB;
  const enemyRook = sign * WR;
  const enemyQueen = sign * WQ;
  const enemyPawn = sign * WP;

  // Knight attacks
  const kTargets = KNIGHT_ATTACKS[sq];
  for (let i = 0; i < kTargets.length; i++) {
    if (board[kTargets[i]] === enemyKnight) return true;
  }

  // King attacks
  const kingTargets = KING_ATTACKS[sq];
  for (let i = 0; i < kingTargets.length; i++) {
    if (board[kingTargets[i]] === enemyKing) return true;
  }

  // Pawn attacks (if custom FEN includes pawns)
  const f = sq & 7;
  const r = sq >> 3;
  const pawnOriginRank = attackerColor === 'w' ? r - 1 : r + 1;
  if (pawnOriginRank >= 0 && pawnOriginRank < 8) {
    if (f > 0 && board[(pawnOriginRank << 3) | (f - 1)] === enemyPawn) return true;
    if (f < 7 && board[(pawnOriginRank << 3) | (f + 1)] === enemyPawn) return true;
  }

  // Orthogonal rays (Rook / Queen)
  for (let d = 0; d < 4; d++) {
    const [df, dr] = ORTHO_DIRS[d];
    let nf = f + df;
    let nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const occ = board[(nr << 3) | nf];
      if (occ !== 0) {
        if (occ === enemyRook || occ === enemyQueen) return true;
        break;
      }
      nf += df;
      nr += dr;
    }
  }

  // Diagonal rays (Bishop / Queen)
  for (let d = 0; d < 4; d++) {
    const [df, dr] = DIAG_DIRS[d];
    let nf = f + df;
    let nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const occ = board[(nr << 3) | nf];
      if (occ !== 0) {
        if (occ === enemyBishop || occ === enemyQueen) return true;
        break;
      }
      nf += df;
      nr += dr;
    }
  }

  return false;
}

/**
 * Builds a 64-byte mask where out[sq] = 1 iff `attackerColor` attacks `sq`.
 */
export function getAttackedSquaresMask(
  board: Int8Array,
  attackerColor: Color,
  out?: Uint8Array
): Uint8Array {
  const mask = out ?? new Uint8Array(64);
  mask.fill(0);
  const wantWhite = attackerColor === 'w';

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0 || (wantWhite ? p < 0 : p > 0)) continue;
    const abs = Math.abs(p);
    const f = sq & 7;
    const r = sq >> 3;

    if (abs === WN) {
      const targets = KNIGHT_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) mask[targets[i]] = 1;
    } else if (abs === WK) {
      const targets = KING_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) mask[targets[i]] = 1;
    } else if (abs === WP) {
      const nr = wantWhite ? r + 1 : r - 1;
      if (nr >= 0 && nr < 8) {
        if (f > 0) mask[(nr << 3) | (f - 1)] = 1;
        if (f < 7) mask[(nr << 3) | (f + 1)] = 1;
      }
    } else {
      const dirs = abs === WR ? ORTHO_DIRS : abs === WB ? DIAG_DIRS : ALL_DIRS;
      for (let d = 0; d < dirs.length; d++) {
        const [df, dr] = dirs[d];
        let nf = f + df;
        let nr = r + dr;
        while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
          const nsq = (nr << 3) | nf;
          mask[nsq] = 1;
          if (board[nsq] !== 0) break;
          nf += df;
          nr += dr;
        }
      }
    }
  }

  return mask;
}

/**
 * Generates all strictly legal Racing Kings moves (no castling, no en passant,
 * and NEVER leaving own King OR opponent King in check).
 */
export function getRacingKingsLegalMovesFast(
  state: RacingKingsBoardState,
  out?: FastMove[]
): FastMove[] {
  const moves = out ?? [];
  moves.length = 0;

  const { board, turn } = state;
  const isWhite = turn === 'w';
  const oppColor: Color = isWhite ? 'b' : 'w';
  const ownKingSqInit = isWhite ? state.whiteKingSq : state.blackKingSq;
  const oppKingSq = isWhite ? state.blackKingSq : state.whiteKingSq;

  const tryPushMove = (from: number, to: number, pieceAbs: number, promotion = 0) => {
    const capturedSigned = board[to];
    const capturedAbs = Math.abs(capturedSigned);
    if (capturedAbs === WK) return; // Kings can never be captured

    const origFrom = board[from];
    const placed = promotion > 0 ? (isWhite ? promotion : -promotion) : origFrom;

    board[from] = 0;
    board[to] = placed;

    const ownKingSq = pieceAbs === WK ? to : ownKingSqInit;
    const ownInCheck =
      ownKingSq >= 0 && isSquareAttackedBy(board, ownKingSq, oppColor);
    const oppInCheck =
      !ownInCheck && oppKingSq >= 0 && isSquareAttackedBy(board, oppKingSq, turn);

    board[from] = origFrom;
    board[to] = capturedSigned;

    if (!ownInCheck && !oppInCheck) {
      moves.push({
        from,
        to,
        piece: pieceAbs,
        captured: capturedAbs,
        promotion,
      });
    }
  };

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0 || (isWhite ? p < 0 : p > 0)) continue;
    const abs = Math.abs(p);
    const f = sq & 7;
    const r = sq >> 3;

    if (abs === WN) {
      const targets = KNIGHT_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) {
        const to = targets[i];
        const occ = board[to];
        if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
        tryPushMove(sq, to, WN);
      }
    } else if (abs === WK) {
      const targets = KING_ATTACKS[sq];
      for (let i = 0; i < targets.length; i++) {
        const to = targets[i];
        const occ = board[to];
        if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
        tryPushMove(sq, to, WK);
      }
    } else if (abs === WP) {
      const dir = isWhite ? 1 : -1;
      const nr = r + dir;
      if (nr >= 0 && nr < 8) {
        const fwd = (nr << 3) | f;
        if (board[fwd] === 0) {
          if (nr === 7 || nr === 0) {
            for (const promo of [WQ, WR, WB, WN]) tryPushMove(sq, fwd, WP, promo);
          } else {
            tryPushMove(sq, fwd, WP);
            const startRank = isWhite ? 1 : 6;
            if (r === startRank) {
              const fwd2 = ((r + dir * 2) << 3) | f;
              if (board[fwd2] === 0) tryPushMove(sq, fwd2, WP);
            }
          }
        }
        for (const df of [-1, 1]) {
          const nf = f + df;
          if (nf < 0 || nf > 7) continue;
          const capSq = (nr << 3) | nf;
          const occ = board[capSq];
          if (occ !== 0 && (isWhite ? occ < 0 : occ > 0)) {
            if (nr === 7 || nr === 0) {
              for (const promo of [WQ, WR, WB, WN]) tryPushMove(sq, capSq, WP, promo);
            } else {
              tryPushMove(sq, capSq, WP);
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
          const occ = board[to];
          if (occ === 0) {
            tryPushMove(sq, to, abs);
          } else {
            if (isWhite ? occ < 0 : occ > 0) {
              tryPushMove(sq, to, abs);
            }
            break;
          }
          nf += df;
          nr += dr;
        }
      }
    }
  }

  return moves;
}

function buildSanForFastMove(
  m: FastMove,
  allLegal: FastMove[]
): string {
  const fromSq = idxToSquare(m.from);
  const toSq = idxToSquare(m.to);
  const captureChar = m.captured !== 0 ? 'x' : '';
  const promoSuffix =
    m.promotion !== 0 ? `=${PIECE_TYPE_SYMBOLS[m.promotion].toUpperCase()}` : '';

  if (m.piece === WP) {
    return m.captured !== 0
      ? `${fromSq[0]}x${toSq}${promoSuffix}`
      : `${toSq}${promoSuffix}`;
  }

  const pieceLetter = PIECE_TYPE_SYMBOLS[m.piece].toUpperCase();
  let disambig = '';

  if (m.piece !== WK) {
    const peers = allLegal.filter(
      (other) =>
        other.from !== m.from &&
        other.to === m.to &&
        other.piece === m.piece
    );
    if (peers.length > 0) {
      const sameFile = peers.some((p) => (p.from & 7) === (m.from & 7));
      const sameRank = peers.some((p) => (p.from >> 3) === (m.from >> 3));
      if (!sameFile) {
        disambig = fromSq[0];
      } else if (!sameRank) {
        disambig = fromSq[1];
      } else {
        disambig = fromSq;
      }
    }
  }

  return `${pieceLetter}${disambig}${captureChar}${toSq}${promoSuffix}`;
}

export function fastMoveToRacingKingsMove(
  m: FastMove,
  turn: Color,
  allLegal: FastMove[]
): RacingKingsMove {
  const from = idxToSquare(m.from);
  const to = idxToSquare(m.to);
  const promotion = m.promotion !== 0 ? PIECE_TYPE_SYMBOLS[m.promotion] : undefined;
  return {
    from,
    to,
    piece: PIECE_TYPE_SYMBOLS[m.piece],
    color: turn,
    captured: m.captured !== 0 ? PIECE_TYPE_SYMBOLS[m.captured] : undefined,
    promotion,
    san: buildSanForFastMove(m, allLegal),
    uci: `${from}${to}${promotion ?? ''}`,
    landsKingOnEighth: m.piece === WK && m.to >= 56,
  };
}

/**
 * Public Racing Kings legal move generator for a FEN string.
 * Strictly forbids castling, en passant, self-check, and giving check.
 */
export function getRacingKingsLegalMoves(
  fen: string,
  options?: { square?: Square; whiteOnEighth?: boolean }
): RacingKingsMove[] {
  const state = parseRacingKingsFen(fen, options?.whiteOnEighth);
  const fastMoves = getRacingKingsLegalMovesFast(state);
  const filterIdx = options?.square ? squareToIdx(options.square) : -1;

  const result: RacingKingsMove[] = [];
  for (let i = 0; i < fastMoves.length; i++) {
    const m = fastMoves[i];
    if (filterIdx !== -1 && m.from !== filterIdx) continue;
    result.push(fastMoveToRacingKingsMove(m, state.turn, fastMoves));
  }
  return result;
}

export function hasBlackEqualizerMoveFast(state: RacingKingsBoardState): boolean {
  if (state.turn !== 'b') return false;
  if (state.blackKingSq < 48 || state.blackKingSq >= 56) {
    // Black King is not even on Rank 7 (unless custom FEN has a jump? Kings move 1 square)
    return false;
  }
  const targets = KING_ATTACKS[state.blackKingSq];
  const { board, whiteKingSq, blackKingSq } = state;

  for (let i = 0; i < targets.length; i++) {
    const to = targets[i];
    if (to < 56) continue; // Only Rank 8 squares qualify
    const occ = board[to];
    if (occ < 0 || occ === WK) continue;

    const origFrom = board[blackKingSq];
    board[blackKingSq] = 0;
    board[to] = origFrom;

    const blackInCheck = isSquareAttackedBy(board, to, 'w');
    const whiteInCheck =
      !blackInCheck && whiteKingSq >= 0 && isSquareAttackedBy(board, whiteKingSq, 'b');

    board[blackKingSq] = origFrom;
    board[to] = occ;

    if (!blackInCheck && !whiteInCheck) {
      return true;
    }
  }
  return false;
}

export function getRacingKingsStatus(
  fen: string,
  whiteOnEighthOverride?: boolean
): RacingKingsStatusSummary {
  const state = parseRacingKingsFen(fen, whiteOnEighthOverride);
  const blackOnEighth = state.blackKingSq >= 56;
  const whiteOnEighth = state.whiteOnEighth || state.whiteKingSq >= 56;

  if (blackOnEighth && whiteOnEighth) {
    return {
      status: 'equalizer_draw',
      winner: null,
      isGameOver: true,
      isDraw: true,
      whiteOnEighth: true,
      blackCanEqualize: false,
      turn: state.turn,
    };
  }

  if (blackOnEighth) {
    return {
      status: 'black_win',
      winner: 'b',
      isGameOver: true,
      isDraw: false,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: state.turn,
    };
  }

  if (whiteOnEighth) {
    if (state.turn === 'b') {
      const canEqualize = hasBlackEqualizerMoveFast(state);
      if (!canEqualize) {
        return {
          status: 'white_win',
          winner: 'w',
          isGameOver: true,
          isDraw: false,
          whiteOnEighth: true,
          blackCanEqualize: false,
          turn: state.turn,
        };
      }
      return {
        status: 'ongoing',
        winner: null,
        isGameOver: false,
        isDraw: false,
        whiteOnEighth: true,
        blackCanEqualize: true,
        turn: state.turn,
      };
    }

    return {
      status: 'white_win',
      winner: 'w',
      isGameOver: true,
      isDraw: false,
      whiteOnEighth: true,
      blackCanEqualize: false,
      turn: state.turn,
    };
  }

  const legalMoves = getRacingKingsLegalMovesFast(state);
  if (legalMoves.length === 0) {
    return {
      status: 'stalemate',
      winner: null,
      isGameOver: true,
      isDraw: true,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: state.turn,
    };
  }

  if (state.halfmoveClock >= 100) {
    return {
      status: 'fifty_move_draw',
      winner: null,
      isGameOver: true,
      isDraw: true,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: state.turn,
    };
  }

  return {
    status: 'ongoing',
    winner: null,
    isGameOver: false,
    isDraw: false,
    whiteOnEighth: false,
    blackCanEqualize: false,
    turn: state.turn,
  };
}

/**
 * Applies a Racing Kings move (UCI string, SAN string, or { from, to, promotion })
 * and resolves the 8th-Rank Finish Line, Equalizer Draw, and Stalemate rules.
 */
export function applyRacingKingsMove(
  fen: string,
  moveInput: string | { from: Square; to: Square; promotion?: PieceSymbol },
  prevWhiteOnEighth?: boolean
): RacingKingsApplyResult {
  const state = parseRacingKingsFen(fen, prevWhiteOnEighth);
  const fastMoves = getRacingKingsLegalMovesFast(state);

  let chosenFast: FastMove | null = null;
  let chosenPublic: RacingKingsMove | null = null;

  if (typeof moveInput === 'string') {
    const trimmed = moveInput.trim();
    for (let i = 0; i < fastMoves.length; i++) {
      const pub = fastMoveToRacingKingsMove(fastMoves[i], state.turn, fastMoves);
      if (pub.uci === trimmed || pub.san === trimmed) {
        chosenFast = fastMoves[i];
        chosenPublic = pub;
        break;
      }
    }
  } else {
    const fromIdx = squareToIdx(moveInput.from);
    const toIdx = squareToIdx(moveInput.to);
    const promoCode = moveInput.promotion
      ? Math.abs(symbolToPieceCode(moveInput.promotion, 'w'))
      : 0;
    for (let i = 0; i < fastMoves.length; i++) {
      const fm = fastMoves[i];
      if (
        fm.from === fromIdx &&
        fm.to === toIdx &&
        (fm.promotion === promoCode || (fm.promotion === 0 && promoCode === 0))
      ) {
        chosenFast = fm;
        chosenPublic = fastMoveToRacingKingsMove(fm, state.turn, fastMoves);
        break;
      }
    }
  }

  if (!chosenFast || !chosenPublic) {
    throw new Error(`Illegal Racing Kings move: ${JSON.stringify(moveInput)} on ${fen}`);
  }

  const nextState = cloneBoardState(state);
  const movedPieceSigned = nextState.board[chosenFast.from];
  nextState.board[chosenFast.from] = 0;
  nextState.board[chosenFast.to] =
    chosenFast.promotion !== 0
      ? state.turn === 'w'
        ? chosenFast.promotion
        : -chosenFast.promotion
      : movedPieceSigned;

  if (chosenFast.piece === WK) {
    if (state.turn === 'w') {
      nextState.whiteKingSq = chosenFast.to;
    } else {
      nextState.blackKingSq = chosenFast.to;
    }
  }

  nextState.turn = state.turn === 'w' ? 'b' : 'w';
  nextState.halfmoveClock =
    chosenFast.captured !== 0 || chosenFast.piece === WP
      ? 0
      : state.halfmoveClock + 1;
  nextState.fullmoveNumber =
    state.turn === 'b' ? state.fullmoveNumber + 1 : state.fullmoveNumber;

  const whiteJustReachedEighth =
    state.turn === 'w' && chosenFast.piece === WK && chosenFast.to >= 56;
  const blackJustReachedEighth =
    state.turn === 'b' && chosenFast.piece === WK && chosenFast.to >= 56;

  // Evaluate Equalizer & 8th-Rank Finish Line rules
  if (state.turn === 'b' && state.whiteOnEighth) {
    nextState.whiteOnEighth = true;
    const nextFen = serializeRacingKingsFen(nextState);
    if (blackJustReachedEighth) {
      return {
        fen: nextFen,
        move: chosenPublic,
        status: 'equalizer_draw',
        winner: null,
        isGameOver: true,
        isDraw: true,
        whiteOnEighth: true,
        blackCanEqualize: false,
        turn: nextState.turn,
        halfmoveClock: nextState.halfmoveClock,
        fullmoveNumber: nextState.fullmoveNumber,
      };
    }
    return {
      fen: nextFen,
      move: chosenPublic,
      status: 'white_win',
      winner: 'w',
      isGameOver: true,
      isDraw: false,
      whiteOnEighth: true,
      blackCanEqualize: false,
      turn: nextState.turn,
      halfmoveClock: nextState.halfmoveClock,
      fullmoveNumber: nextState.fullmoveNumber,
    };
  }

  if (blackJustReachedEighth) {
    nextState.whiteOnEighth = false;
    const nextFen = serializeRacingKingsFen(nextState);
    return {
      fen: nextFen,
      move: chosenPublic,
      status: 'black_win',
      winner: 'b',
      isGameOver: true,
      isDraw: false,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: nextState.turn,
      halfmoveClock: nextState.halfmoveClock,
      fullmoveNumber: nextState.fullmoveNumber,
    };
  }

  if (whiteJustReachedEighth) {
    nextState.whiteOnEighth = true;
    const blackCanEqualize = hasBlackEqualizerMoveFast(nextState);
    const nextFen = serializeRacingKingsFen(nextState);
    if (!blackCanEqualize) {
      return {
        fen: nextFen,
        move: chosenPublic,
        status: 'white_win',
        winner: 'w',
        isGameOver: true,
        isDraw: false,
        whiteOnEighth: true,
        blackCanEqualize: false,
        turn: nextState.turn,
        halfmoveClock: nextState.halfmoveClock,
        fullmoveNumber: nextState.fullmoveNumber,
      };
    }
    return {
      fen: nextFen,
      move: chosenPublic,
      status: 'ongoing',
      winner: null,
      isGameOver: false,
      isDraw: false,
      whiteOnEighth: true,
      blackCanEqualize: true,
      turn: nextState.turn,
      halfmoveClock: nextState.halfmoveClock,
      fullmoveNumber: nextState.fullmoveNumber,
    };
  }

  nextState.whiteOnEighth = false;
  const nextFen = serializeRacingKingsFen(nextState);
  const nextLegal = getRacingKingsLegalMovesFast(nextState);

  if (nextLegal.length === 0) {
    return {
      fen: nextFen,
      move: chosenPublic,
      status: 'stalemate',
      winner: null,
      isGameOver: true,
      isDraw: true,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: nextState.turn,
      halfmoveClock: nextState.halfmoveClock,
      fullmoveNumber: nextState.fullmoveNumber,
    };
  }

  if (nextState.halfmoveClock >= 100) {
    return {
      fen: nextFen,
      move: chosenPublic,
      status: 'fifty_move_draw',
      winner: null,
      isGameOver: true,
      isDraw: true,
      whiteOnEighth: false,
      blackCanEqualize: false,
      turn: nextState.turn,
      halfmoveClock: nextState.halfmoveClock,
      fullmoveNumber: nextState.fullmoveNumber,
    };
  }

  return {
    fen: nextFen,
    move: chosenPublic,
    status: 'ongoing',
    winner: null,
    isGameOver: false,
    isDraw: false,
    whiteOnEighth: false,
    blackCanEqualize: false,
    turn: nextState.turn,
    halfmoveClock: nextState.halfmoveClock,
    fullmoveNumber: nextState.fullmoveNumber,
  };
}

// Pre-allocated scratch buffers for zero-GC BFS inside engine search
const bfsDistSafe = new Int8Array(64);
const bfsDistClear = new Int8Array(64);
const bfsQueue = new Uint8Array(64);
const bfsEnemyMaskScratch = new Uint8Array(64);

/**
 * Shortest Safe King Path to Rank 8 via BFS.
 * - `safeSteps`: minimum King moves to Rank 8 over squares NOT attacked by enemy pieces
 *   (and not stepping onto enemy King).
 * - `clearLaneSteps`: minimum King moves to Rank 8 over squares NOT attacked by enemy pieces
 *   AND NOT occupied by friendly pieces.
 * - `safeNextSquares`: immediate safe neighbor squares on shortest safe paths.
 */
export function computeShortestSafeKingPath(
  board: Int8Array,
  color: Color,
  enemyAttackedMask?: Uint8Array
): KingPathResult {
  const ownKing = color === 'w' ? WK : BK;
  const enemyKing = color === 'w' ? BK : WK;
  let kingSq = -1;
  let enemyKingSq = -1;

  for (let i = 0; i < 64; i++) {
    if (board[i] === ownKing) kingSq = i;
    else if (board[i] === enemyKing) enemyKingSq = i;
  }

  if (kingSq === -1) {
    return { safeSteps: 99, clearLaneSteps: 99, safeNextSquares: [] };
  }
  if (kingSq >= 56) {
    return { safeSteps: 0, clearLaneSteps: 0, safeNextSquares: [] };
  }

  const oppColor: Color = color === 'w' ? 'b' : 'w';
  const enemyMask =
    enemyAttackedMask ?? getAttackedSquaresMask(board, oppColor, bfsEnemyMaskScratch);
  const isWhite = color === 'w';

  // 1. Safe BFS ignoring own pieces (only blocked by enemy attacks & enemy King)
  bfsDistSafe.fill(-1);
  bfsDistSafe[kingSq] = 0;
  let head = 0;
  let tail = 0;
  bfsQueue[tail++] = kingSq;

  let safeSteps = 99;
  while (head < tail) {
    const cur = bfsQueue[head++];
    const d = bfsDistSafe[cur];
    if (cur >= 56) {
      safeSteps = d;
      break;
    }
    const neighbors = KING_ATTACKS[cur];
    for (let i = 0; i < neighbors.length; i++) {
      const nsq = neighbors[i];
      if (bfsDistSafe[nsq] !== -1) continue;
      if (enemyMask[nsq] !== 0 || nsq === enemyKingSq) continue;
      bfsDistSafe[nsq] = d + 1;
      bfsQueue[tail++] = nsq;
    }
  }

  // Immediate safe neighbor squares that advance toward Rank 8 (prefer highest rank)
  const safeNextSquares: number[] = [];
  const kingNeighbors = KING_ATTACKS[kingSq];
  for (let i = 0; i < kingNeighbors.length; i++) {
    const nsq = kingNeighbors[i];
    if (enemyMask[nsq] !== 0 || nsq === enemyKingSq) continue;
    const occ = board[nsq];
    if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
    safeNextSquares.push(nsq);
  }

  // 2. Clear-lane BFS (also avoids own pieces)
  bfsDistClear.fill(-1);
  bfsDistClear[kingSq] = 0;
  head = 0;
  tail = 0;
  bfsQueue[tail++] = kingSq;

  let clearLaneSteps = 99;
  while (head < tail) {
    const cur = bfsQueue[head++];
    const d = bfsDistClear[cur];
    if (cur >= 56) {
      clearLaneSteps = d;
      break;
    }
    const neighbors = KING_ATTACKS[cur];
    for (let i = 0; i < neighbors.length; i++) {
      const nsq = neighbors[i];
      if (bfsDistClear[nsq] !== -1) continue;
      if (enemyMask[nsq] !== 0 || nsq === enemyKingSq) continue;
      const occ = board[nsq];
      if (occ !== 0 && (isWhite ? occ > 0 : occ < 0)) continue;
      bfsDistClear[nsq] = d + 1;
      bfsQueue[tail++] = nsq;
    }
  }

  return {
    safeSteps,
    clearLaneSteps,
    safeNextSquares,
  };
}
