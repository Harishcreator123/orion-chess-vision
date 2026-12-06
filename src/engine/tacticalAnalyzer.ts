import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';

export type PieceCode = PieceSymbol;

export interface BoardPieceAt {
  color: Color;
  type: PieceSymbol;
  square: Square;
}

export interface PinThreat {
  kind: 'absolute' | 'relative';
  pinnedPiece: PieceSymbol;
  pinnedSquare: Square;
  pinnerPiece: PieceSymbol;
  pinnerSquare: Square;
  targetPiece: PieceSymbol;
  targetSquare: Square;
  description: string;
}

export interface DirectAttackThreat {
  targetPiece: PieceSymbol;
  targetSquare: Square;
  attackers: BoardPieceAt[];
  defendersCount: number;
  severity: 'critical' | 'high' | 'medium';
  description: string;
}

export interface ForkThreat {
  forkerPiece: PieceSymbol;
  forkerSquare: Square;
  targets: Array<{ piece: PieceSymbol; square: Square }>;
  description: string;
}

export interface DiscoveredThreat {
  kind: 'active_discovered' | 'latent_discovered';
  sliderPiece: PieceSymbol;
  sliderSquare: Square;
  blockerOrMovedPiece: PieceSymbol;
  pivotSquare: Square;
  targetPiece: PieceSymbol;
  targetSquare: Square;
  description: string;
}

export interface AttackVector {
  from: Square;
  to: Square;
  label: string;
  severity: 'critical' | 'high' | 'medium';
}

export interface EnemyAttackArrow {
  from: Square;
  to: Square;
  kind: 'piece_attack' | 'king_zone';
  severity: 'critical' | 'high' | 'medium';
  attackerPiece: PieceSymbol;
  targetPiece?: PieceSymbol;
}

export interface DangerSquareInfo {
  square: Square;
  severity: 'critical' | 'high' | 'medium';
  isAttacked: boolean;
  isHanging: boolean;
  isPinned: boolean;
  pinKind?: 'absolute' | 'relative';
  attackerCount: number;
}

export interface TacticalScanResult {
  inCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  pins: PinThreat[];
  directAttacks: DirectAttackThreat[];
  forks: ForkThreat[];
  discoveredThreats: DiscoveredThreat[];
  incomingVectors: AttackVector[];
  enemyAttackArrows: EnemyAttackArrow[];
  dangerSquares: DangerSquareInfo[];
  materialBalance: number; // positive = advantage for userColor
}

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'Pawn',
  n: 'Knight',
  b: 'Bishop',
  r: 'Rook',
  q: 'Queen',
  k: 'King',
};

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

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

function squareToCoords(sq: Square): [number, number] {
  const file = sq.charCodeAt(0) - 97;
  const rank = Number(sq[1]) - 1;
  return [file, rank];
}

function coordsToSquare(file: number, rank: number): Square | null {
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
  return `${FILES[file]}${rank + 1}` as Square;
}

type BoardGrid = Array<Array<{ color: Color; type: PieceSymbol } | null>>;

function buildGrid(chess: Chess): BoardGrid {
  // chess.board() returns rank 8 down to rank 1 (index 0 is rank 8).
  const raw = chess.board();
  const grid: BoardGrid = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const cell = raw[7 - r]?.[f];
      if (cell) {
        grid[r][f] = { color: cell.color, type: cell.type };
      }
    }
  }
  return grid;
}

function getPseudoAttackedSquares(grid: BoardGrid, fromSq: Square): Square[] {
  const [f, r] = squareToCoords(fromSq);
  const piece = grid[r]?.[f];
  if (!piece) return [];

  const attacked: Square[] = [];

  if (piece.type === 'p') {
    const dir = piece.color === 'w' ? 1 : -1;
    for (const df of [-1, 1]) {
      const sq = coordsToSquare(f + df, r + dir);
      if (sq) attacked.push(sq);
    }
    return attacked;
  }

  if (piece.type === 'n') {
    for (const [df, dr] of KNIGHT_DELTAS) {
      const sq = coordsToSquare(f + df, r + dr);
      if (sq) attacked.push(sq);
    }
    return attacked;
  }

  if (piece.type === 'k') {
    for (const [df, dr] of ALL_DIRS) {
      const sq = coordsToSquare(f + df, r + dr);
      if (sq) attacked.push(sq);
    }
    return attacked;
  }

  const dirs =
    piece.type === 'r' ? ORTHO_DIRS : piece.type === 'b' ? DIAG_DIRS : ALL_DIRS;

  for (const [df, dr] of dirs) {
    let nf = f + df;
    let nr = r + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      const sq = coordsToSquare(nf, nr)!;
      attacked.push(sq);
      if (grid[nr][nf] !== null) break;
      nf += df;
      nr += dr;
    }
  }

  return attacked;
}

function listPieces(grid: BoardGrid, color?: Color): BoardPieceAt[] {
  const list: BoardPieceAt[] = [];
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const cell = grid[r][f];
      if (cell && (!color || cell.color === color)) {
        list.push({
          color: cell.color,
          type: cell.type,
          square: coordsToSquare(f, r)!,
        });
      }
    }
  }
  return list;
}

function getAttackersOfSquare(
  grid: BoardGrid,
  targetSq: Square,
  attackerColor: Color
): BoardPieceAt[] {
  const attackers: BoardPieceAt[] = [];
  for (const p of listPieces(grid, attackerColor)) {
    const squares = getPseudoAttackedSquares(grid, p.square);
    if (squares.includes(targetSq)) {
      attackers.push(p);
    }
  }
  return attackers;
}

function isDirAlignedWithPiece(df: number, dr: number, pieceType: PieceSymbol): boolean {
  if (pieceType === 'q') return true;
  if (pieceType === 'r') return df === 0 || dr === 0;
  if (pieceType === 'b') return df !== 0 && dr !== 0;
  return false;
}

export function scanTacticalThreats(
  fen: string,
  userColor: Color,
  options?: {
    prevFen?: string | null;
    lastMove?: { from: Square; to: Square; color: Color; piece?: PieceSymbol } | null;
    engineThreatMove?: { from: Square; to: Square; san?: string } | null;
  }
): TacticalScanResult {
  const chess = new Chess(fen);
  const opponentColor: Color = userColor === 'w' ? 'b' : 'w';
  const grid = buildGrid(chess);
  const userPieces = listPieces(grid, userColor);
  const oppPieces = listPieces(grid, opponentColor);

  // Material balance (excluding King)
  let materialBalance = 0;
  for (const p of userPieces) {
    if (p.type !== 'k') materialBalance += PIECE_VALUES[p.type];
  }
  for (const p of oppPieces) {
    if (p.type !== 'k') materialBalance -= PIECE_VALUES[p.type];
  }

  // 1. Pins (Absolute against King + Relative against higher-value friendly pieces)
  const pins: PinThreat[] = [];
  const pinKeys = new Set<string>();

  for (const opp of oppPieces) {
    if (opp.type !== 'q' && opp.type !== 'r' && opp.type !== 'b') continue;
    const [of, or] = squareToCoords(opp.square);
    const dirs = opp.type === 'r' ? ORTHO_DIRS : opp.type === 'b' ? DIAG_DIRS : ALL_DIRS;

    for (const [df, dr] of dirs) {
      let nf = of + df;
      let nr = or + dr;
      let firstUser: BoardPieceAt | null = null;

      while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
        const cell = grid[nr][nf];
        const sq = coordsToSquare(nf, nr)!;
        if (cell) {
          if (cell.color === opponentColor) {
            break; // blocked by opponent's own piece
          }
          if (!firstUser) {
            firstUser = { color: cell.color, type: cell.type, square: sq };
          } else {
            // Second user piece along the ray!
            if (cell.type === 'k') {
              const key = `abs:${firstUser.square}:${opp.square}`;
              if (!pinKeys.has(key)) {
                pinKeys.add(key);
                pins.push({
                  kind: 'absolute',
                  pinnedPiece: firstUser.type,
                  pinnedSquare: firstUser.square,
                  pinnerPiece: opp.type,
                  pinnerSquare: opp.square,
                  targetPiece: 'k',
                  targetSquare: sq,
                  description: `Absolute pin: ${PIECE_NAMES[firstUser.type]} on ${firstUser.square} cannot move off the ${opp.square}–${sq} line without exposing King on ${sq} to ${PIECE_NAMES[opp.type]} (${opp.square}).`,
                });
              }
            } else if (PIECE_VALUES[cell.type] > PIECE_VALUES[firstUser.type]) {
              const key = `rel:${firstUser.square}:${opp.square}`;
              if (!pinKeys.has(key)) {
                pinKeys.add(key);
                pins.push({
                  kind: 'relative',
                  pinnedPiece: firstUser.type,
                  pinnedSquare: firstUser.square,
                  pinnerPiece: opp.type,
                  pinnerSquare: opp.square,
                  targetPiece: cell.type,
                  targetSquare: sq,
                  description: `Relative pin: ${PIECE_NAMES[firstUser.type]} on ${firstUser.square} shields ${PIECE_NAMES[cell.type]} on ${sq} from opponent ${PIECE_NAMES[opp.type]} (${opp.square}).`,
                });
              }
            }
            break;
          }
        }
        nf += df;
        nr += dr;
      }
    }
  }

  // 2. Direct Attacks & Forks
  const directAttacks: DirectAttackThreat[] = [];
  const oppAttackMap = new Map<Square, BoardPieceAt[]>();

  for (const opp of oppPieces) {
    for (const sq of getPseudoAttackedSquares(grid, opp.square)) {
      const [tf, tr] = squareToCoords(sq);
      const occupant = grid[tr][tf];
      if (occupant && occupant.color === userColor) {
        const list = oppAttackMap.get(sq) || [];
        list.push(opp);
        oppAttackMap.set(sq, list);
      }
    }
  }

  const forks: ForkThreat[] = [];
  for (const opp of oppPieces) {
    const attackedUserPieces: Array<{ piece: PieceSymbol; square: Square }> = [];
    for (const sq of getPseudoAttackedSquares(grid, opp.square)) {
      const [tf, tr] = squareToCoords(sq);
      const occ = grid[tr][tf];
      if (occ && occ.color === userColor) {
        attackedUserPieces.push({ piece: occ.type, square: sq });
      }
    }
    if (attackedUserPieces.length >= 2) {
      const hasKingOrMajor = attackedUserPieces.some(
        (t) => t.piece === 'k' || t.piece === 'q' || t.piece === 'r'
      );
      const nonPawnsCount = attackedUserPieces.filter((t) => t.piece !== 'p').length;
      if (hasKingOrMajor || nonPawnsCount >= 2 || attackedUserPieces.length >= 2) {
        const targetsDesc = attackedUserPieces
          .map((t) => `${PIECE_NAMES[t.piece]} (${t.square})`)
          .join(' & ');
        forks.push({
          forkerPiece: opp.type,
          forkerSquare: opp.square,
          targets: attackedUserPieces,
          description: `Fork alert: Opponent ${PIECE_NAMES[opp.type]} on ${opp.square} simultaneously attacks ${targetsDesc}.`,
        });
      }
    }
  }

  for (const up of userPieces) {
    const attackers = oppAttackMap.get(up.square);
    if (!attackers || attackers.length === 0) continue;
    const defenders = getAttackersOfSquare(grid, up.square, userColor);
    const minAttackerVal = Math.min(...attackers.map((a) => PIECE_VALUES[a.type]));
    const targetVal = PIECE_VALUES[up.type];

    let severity: 'critical' | 'high' | 'medium' = 'medium';
    if (up.type === 'k') {
      severity = 'critical';
    } else if (defenders.length === 0 && up.type !== 'p') {
      severity = 'critical';
    } else if (minAttackerVal < targetVal || defenders.length === 0) {
      severity = 'high';
    }

    const attackerNames = attackers
      .map((a) => `${PIECE_NAMES[a.type]} (${a.square})`)
      .join(', ');
    const defLabel =
      up.type === 'k'
        ? 'CHECK'
        : defenders.length === 0
          ? 'UNDEFENDED'
          : `defended ×${defenders.length}`;

    directAttacks.push({
      targetPiece: up.type,
      targetSquare: up.square,
      attackers,
      defendersCount: defenders.length,
      severity,
      description: `${PIECE_NAMES[up.type]} on ${up.square} (${defLabel}) attacked by ${attackerNames}.`,
    });
  }

  directAttacks.sort((a, b) => {
    const rank = { critical: 0, high: 1, medium: 2 };
    if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
    return PIECE_VALUES[b.targetPiece] - PIECE_VALUES[a.targetPiece];
  });

  // 3. Discovered Threats (active from opponent's last move + latent blockers)
  const discoveredThreats: DiscoveredThreat[] = [];
  const discoveredKeys = new Set<string>();

  if (options?.lastMove && options.lastMove.color === opponentColor && options.prevFen) {
    const prevChess = new Chess(options.prevFen);
    const prevGrid = buildGrid(prevChess);
    const [mf, mr] = squareToCoords(options.lastMove.from);

    for (const [df, dr] of ALL_DIRS) {
      // Search backward from moved square to find an opponent slider
      let bf = mf - df;
      let br = mr - dr;
      let slider: BoardPieceAt | null = null;
      while (bf >= 0 && bf < 8 && br >= 0 && br < 8) {
        const cell = grid[br][bf];
        if (cell) {
          if (
            cell.color === opponentColor &&
            isDirAlignedWithPiece(df, dr, cell.type)
          ) {
            slider = {
              color: cell.color,
              type: cell.type,
              square: coordsToSquare(bf, br)!,
            };
          }
          break;
        }
        bf -= df;
        br -= dr;
      }

      if (!slider) continue;

      // Search forward from moved square to see what user piece is now exposed
      let ff = mf + df;
      let fr = mr + dr;
      while (ff >= 0 && ff < 8 && fr >= 0 && fr < 8) {
        const cell = grid[fr][ff];
        if (cell) {
          if (cell.color === userColor) {
            const targetSq = coordsToSquare(ff, fr)!;
            // Verify in prevGrid that slider was NOT already hitting targetSq
            const prevAttacks = getPseudoAttackedSquares(prevGrid, slider.square);
            if (!prevAttacks.includes(targetSq)) {
              const movedPiece =
                options.lastMove.piece ??
                grid[squareToCoords(options.lastMove.to)[1]][squareToCoords(options.lastMove.to)[0]]?.type ??
                'p';
              const key = `act:${slider.square}:${targetSq}`;
              discoveredKeys.add(key);
              discoveredThreats.push({
                kind: 'active_discovered',
                sliderPiece: slider.type,
                sliderSquare: slider.square,
                blockerOrMovedPiece: movedPiece,
                pivotSquare: options.lastMove.from,
                targetPiece: cell.type,
                targetSquare: targetSq,
                description: `Discovered attack! Moving ${PIECE_NAMES[movedPiece]} off ${options.lastMove.from} unmasked opponent ${PIECE_NAMES[slider.type]} (${slider.square}) directly onto your ${PIECE_NAMES[cell.type]} on ${targetSq}.`,
              });
            }
          }
          break;
        }
        ff += df;
        fr += dr;
      }
    }
  }

  // Latent discovered threats: Opp slider -> single Opp blocker -> User King/Queen/Rook
  for (const opp of oppPieces) {
    if (opp.type !== 'q' && opp.type !== 'r' && opp.type !== 'b') continue;
    const [of, or] = squareToCoords(opp.square);
    const dirs = opp.type === 'r' ? ORTHO_DIRS : opp.type === 'b' ? DIAG_DIRS : ALL_DIRS;

    for (const [df, dr] of dirs) {
      let nf = of + df;
      let nr = or + dr;
      let blocker: BoardPieceAt | null = null;
      while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
        const cell = grid[nr][nf];
        const sq = coordsToSquare(nf, nr)!;
        if (cell) {
          if (cell.color === opponentColor) {
            if (!blocker) {
              blocker = { color: cell.color, type: cell.type, square: sq };
            } else {
              break;
            }
          } else {
            // User piece
            if (blocker && (cell.type === 'k' || cell.type === 'q' || cell.type === 'r')) {
              const key = `lat:${opp.square}:${blocker.square}:${sq}`;
              if (!discoveredKeys.has(key)) {
                discoveredKeys.add(key);
                discoveredThreats.push({
                  kind: 'latent_discovered',
                  sliderPiece: opp.type,
                  sliderSquare: opp.square,
                  blockerOrMovedPiece: blocker.type,
                  pivotSquare: blocker.square,
                  targetPiece: cell.type,
                  targetSquare: sq,
                  description: `Latent discovered ${cell.type === 'k' ? 'check' : 'attack'}: If opponent ${PIECE_NAMES[blocker.type]} on ${blocker.square} moves, ${PIECE_NAMES[opp.type]} (${opp.square}) aims straight at your ${PIECE_NAMES[cell.type]} on ${sq}.`,
                });
              }
            }
            break;
          }
        }
        nf += df;
        nr += dr;
      }
    }
  }

  // 4. All Active Enemy Attack Arrows, Incoming Vectors & Danger Squares (no truncation)
  const incomingVectors: AttackVector[] = [];
  const enemyAttackArrows: EnemyAttackArrow[] = [];
  const vecSeen = new Set<string>();
  const arrowSeen = new Set<string>();

  if (options?.engineThreatMove) {
    const key = `${options.engineThreatMove.from}-${options.engineThreatMove.to}`;
    vecSeen.add(key);
    incomingVectors.push({
      from: options.engineThreatMove.from,
      to: options.engineThreatMove.to,
      label: options.engineThreatMove.san
        ? `Primary Engine Threat: ${options.engineThreatMove.san} (${options.engineThreatMove.from}→${options.engineThreatMove.to})`
        : `Primary Threat: ${options.engineThreatMove.from}→${options.engineThreatMove.to}`,
      severity: 'critical',
    });
  }

  for (const atk of directAttacks) {
    for (const src of atk.attackers) {
      const key = `${src.square}-${atk.targetSquare}`;
      if (!vecSeen.has(key)) {
        vecSeen.add(key);
        incomingVectors.push({
          from: src.square,
          to: atk.targetSquare,
          label: `${PIECE_NAMES[src.type]} (${src.square}) targets ${PIECE_NAMES[atk.targetPiece]} (${atk.targetSquare})`,
          severity: atk.severity,
        });
      }
      if (!arrowSeen.has(key)) {
        arrowSeen.add(key);
        enemyAttackArrows.push({
          from: src.square,
          to: atk.targetSquare,
          kind: 'piece_attack',
          severity: atk.severity,
          attackerPiece: src.type,
          targetPiece: atk.targetPiece,
        });
      }
    }
  }

  // Always scan key King-zone squares for active enemy piece pressure
  const userKing = userPieces.find((p) => p.type === 'k');
  const inCheck = chess.turn() === userColor && chess.inCheck();

  if (userKing) {
    const [kf, kr] = squareToCoords(userKing.square);
    for (const [df, dr] of ALL_DIRS) {
      const ringSq = coordsToSquare(kf + df, kr + dr);
      if (!ringSq) continue;
      const ringAttackers = getAttackersOfSquare(grid, ringSq, opponentColor);
      for (const ra of ringAttackers) {
        if (ra.type === 'k') continue;
        const key = `${ra.square}-${ringSq}`;
        if (!arrowSeen.has(key)) {
          arrowSeen.add(key);
          enemyAttackArrows.push({
            from: ra.square,
            to: ringSq,
            kind: 'king_zone',
            severity: 'high',
            attackerPiece: ra.type,
          });
        }
        if (!vecSeen.has(key)) {
          vecSeen.add(key);
          incomingVectors.push({
            from: ra.square,
            to: ringSq,
            label: `${PIECE_NAMES[ra.type]} (${ra.square}) pressures King zone square ${ringSq}`,
            severity: 'high',
          });
        }
      }
    }
  }

  // Danger square map: every user piece under attack, hanging, or pinned (absolute/relative)
  const severityRank: Record<'critical' | 'high' | 'medium', number> = {
    critical: 0,
    high: 1,
    medium: 2,
  };
  const dangerMap = new Map<Square, DangerSquareInfo>();

  for (const atk of directAttacks) {
    const isHanging = atk.targetPiece !== 'k' && atk.defendersCount === 0;
    dangerMap.set(atk.targetSquare, {
      square: atk.targetSquare,
      severity: atk.severity,
      isAttacked: true,
      isHanging,
      isPinned: false,
      attackerCount: atk.attackers.length,
    });
  }

  for (const pin of pins) {
    const pinSev: 'critical' | 'high' = pin.kind === 'absolute' ? 'critical' : 'high';
    const existing = dangerMap.get(pin.pinnedSquare);
    if (existing) {
      existing.isPinned = true;
      existing.pinKind = pin.kind;
      if (severityRank[pinSev] < severityRank[existing.severity]) {
        existing.severity = pinSev;
      }
    } else {
      dangerMap.set(pin.pinnedSquare, {
        square: pin.pinnedSquare,
        severity: pinSev,
        isAttacked: false,
        isHanging: false,
        isPinned: true,
        pinKind: pin.kind,
        attackerCount: 0,
      });
    }
  }

  return {
    inCheck,
    isCheckmate: chess.isCheckmate(),
    isStalemate: chess.isStalemate(),
    isDraw: chess.isDraw(),
    pins,
    directAttacks,
    forks,
    discoveredThreats,
    incomingVectors,
    enemyAttackArrows,
    dangerSquares: Array.from(dangerMap.values()),
    materialBalance,
  };
}

/**
 * Generates a concise, chess-accurate explanation of WHY the recommended best move works.
 */
export function explainBestMovePurpose(
  fen: string,
  uciMove: string,
  userColor: Color,
  evalScoreCp: number | null,
  mateIn: number | null
): { san: string; from: Square; to: Square; promotion?: PieceSymbol; purposes: string[] } | null {
  if (!uciMove || uciMove.length < 4) return null;
  const from = uciMove.slice(0, 2) as Square;
  const to = uciMove.slice(2, 4) as Square;
  const promotion = uciMove.length > 4 ? (uciMove[4] as PieceSymbol) : undefined;

  const before = new Chess(fen);
  const preScan = scanTacticalThreats(fen, userColor);
  let moveObj: Move;
  try {
    moveObj = before.move({ from, to, promotion });
  } catch {
    return null;
  }

  const afterFen = before.fen();
  const afterScan = scanTacticalThreats(afterFen, userColor);
  const oppScanAfter = scanTacticalThreats(afterFen, userColor === 'w' ? 'b' : 'w');

  const purposes: string[] = [];

  if (before.isCheckmate()) {
    purposes.push(`Delivers immediate checkmate (${moveObj.san}).`);
    return { san: moveObj.san, from, to, promotion, purposes };
  }

  if (mateIn !== null && mateIn > 0) {
    purposes.push(`Forces checkmate in ${mateIn} move${mateIn === 1 ? '' : 's'}.`);
  }

  if (preScan.inCheck) {
    purposes.push('Safely resolves the check against your King.');
  } else if (before.inCheck()) {
    purposes.push('Seizes initiative with a forcing check.');
  }

  if (moveObj.captured) {
    const capName = PIECE_NAMES[moveObj.captured];
    const capVal = PIECE_VALUES[moveObj.captured];
    const moverVal = PIECE_VALUES[moveObj.piece];
    if (capVal > moverVal) {
      purposes.push(`Wins material by capturing ${capName} on ${to} with ${PIECE_NAMES[moveObj.piece]}.`);
    } else {
      purposes.push(`Captures opponent ${capName} on ${to} to gain tactical/positional edge.`);
    }
  }

  if (moveObj.promotion) {
    purposes.push(`Promotes pawn to ${PIECE_NAMES[moveObj.promotion]} on ${to}.`);
  }

  if (moveObj.isKingsideCastle() || moveObj.isQueensideCastle()) {
    purposes.push(
      `Castles ${moveObj.isKingsideCastle() ? 'kingside' : 'queenside'} to tuck the King into safety and activate the Rook.`
    );
  }

  // Did it create a fork or pin on opponent?
  if (oppScanAfter.forks.length > 0) {
    const f = oppScanAfter.forks.find((x) => x.forkerSquare === to);
    if (f) {
      const tNames = f.targets.map((t) => `${PIECE_NAMES[t.piece]} (${t.square})`).join(' & ');
      purposes.push(`Creates a decisive fork attacking ${tNames}.`);
    }
  }

  if (oppScanAfter.pins.length > 0) {
    const p = oppScanAfter.pins.find((x) => x.pinnerSquare === to);
    if (p) {
      purposes.push(
        `Pins opponent ${PIECE_NAMES[p.pinnedPiece]} (${p.pinnedSquare}) against ${PIECE_NAMES[p.targetPiece]} (${p.targetSquare}).`
      );
    }
  }

  // Did it eliminate direct threats on user's hanging/attacked pieces?
  if (preScan.directAttacks.length > afterScan.directAttacks.length) {
    const resolvedCount = preScan.directAttacks.length - afterScan.directAttacks.length;
    purposes.push(
      `Neutralizes ${resolvedCount} incoming tactical threat${resolvedCount > 1 ? 's' : ''} against your pieces.`
    );
  }

  // Positional heuristics
  const centralSquares = new Set(['d4', 'd5', 'e4', 'e5']);
  const extendedCenter = new Set(['c3', 'c4', 'c5', 'c6', 'd3', 'd6', 'e3', 'e6', 'f3', 'f4', 'f5', 'f6']);
  if (centralSquares.has(to)) {
    purposes.push(`Claims direct control of key central square ${to}.`);
  } else if (extendedCenter.has(to) && (moveObj.piece === 'n' || moveObj.piece === 'b')) {
    purposes.push(`Develops ${PIECE_NAMES[moveObj.piece]} toward active central outposts (${to}).`);
  }

  if (moveObj.piece === 'r' && (to[1] === '7' || to[1] === '2')) {
    purposes.push(`Infiltrates the active rank (${to}) to pressure opponent pawns and King.`);
  } else if (moveObj.piece === 'r' && (to[0] === 'd' || to[0] === 'e' || to[0] === 'c')) {
    purposes.push(`Centralizes the Rook onto the ${to[0]}-file to exert long-term pressure.`);
  }

  if (purposes.length === 0) {
    if (evalScoreCp !== null && evalScoreCp >= 150) {
      purposes.push(
        `Maintains a decisive positional advantage (+${(evalScoreCp / 100).toFixed(2)}) while restricting opponent counterplay.`
      );
    } else if (evalScoreCp !== null && evalScoreCp <= -150) {
      purposes.push(
        `Most resilient defensive resource to maximize counterplay and limit opponent's edge.`
      );
    } else {
      purposes.push(
        `Optimizes piece coordination and prepares tactical initiative from ${from} to ${to}.`
      );
    }
  }

  return {
    san: moveObj.san,
    from,
    to,
    promotion,
    purposes: purposes.slice(0, 3),
  };
}

/**
 * Builds a FEN with the active side flipped (used to probe what the opponent
 * threatens next turn when the user is NOT currently in check).
 */
export function buildFlippedTurnFen(fen: string): string | null {
  const chess = new Chess(fen);
  if (chess.inCheck() || chess.isGameOver()) return null;
  const parts = fen.split(' ');
  if (parts.length < 4) return null;
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-'; // clear en passant square on null move
  const flipped = parts.join(' ');
  try {
    const check = new Chess(flipped);
    void check;
    return flipped;
  } catch {
    return null;
  }
}
