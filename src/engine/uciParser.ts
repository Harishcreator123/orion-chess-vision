export interface UciPvLine {
  multipv: number;
  depth: number;
  seldepth?: number;
  scoreCp: number | null; // relative to side to move
  mateIn: number | null; // relative to side to move
  nodes?: number;
  nps?: number;
  timeMs?: number;
  pv: string[];
}

/**
 * Parses a Stockfish UCI `info ...` line into structured evaluation + PV data.
 * Returns null if the line does not contain a score and pv.
 */
export function parseUciInfoLine(line: string): UciPvLine | null {
  if (!line.startsWith('info ')) return null;
  const tokens = line.trim().split(/\s+/);

  let multipv = 1;
  let depth = 0;
  let seldepth: number | undefined;
  let scoreCp: number | null = null;
  let mateIn: number | null = null;
  let nodes: number | undefined;
  let nps: number | undefined;
  let timeMs: number | undefined;
  let pv: string[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    switch (tok) {
      case 'multipv':
        multipv = Number(tokens[++i] || 1);
        break;
      case 'depth':
        depth = Number(tokens[++i] || 0);
        break;
      case 'seldepth':
        seldepth = Number(tokens[++i] || 0);
        break;
      case 'nodes':
        nodes = Number(tokens[++i] || 0);
        break;
      case 'nps':
        nps = Number(tokens[++i] || 0);
        break;
      case 'time':
        timeMs = Number(tokens[++i] || 0);
        break;
      case 'score': {
        const kind = tokens[++i];
        const rawVal = Number(tokens[++i] || 0);
        if (kind === 'cp') {
          scoreCp = rawVal;
          mateIn = null;
        } else if (kind === 'mate') {
          mateIn = rawVal;
          scoreCp = null;
        }
        break;
      }
      case 'pv':
        pv = tokens.slice(i + 1);
        i = tokens.length;
        break;
      default:
        break;
    }
  }

  if (pv.length === 0 || (scoreCp === null && mateIn === null)) {
    return null;
  }

  return {
    multipv,
    depth,
    seldepth,
    scoreCp,
    mateIn,
    nodes,
    nps,
    timeMs,
    pv,
  };
}

export function parseBestMoveLine(line: string): { bestMove: string; ponder?: string } | null {
  if (!line.startsWith('bestmove ')) return null;
  const parts = line.trim().split(/\s+/);
  const bestMove = parts[1];
  if (!bestMove || bestMove === '(none)') return null;
  const ponder = parts[2] === 'ponder' ? parts[3] : undefined;
  return { bestMove, ponder };
}

/**
 * Formats an evaluation score from White's perspective (or User's perspective) cleanly.
 */
export function formatEvalLabel(scoreCp: number | null, mateIn: number | null): string {
  if (mateIn !== null) {
    const sign = mateIn > 0 ? '+' : '-';
    return `${sign}M${Math.abs(mateIn)}`;
  }
  if (scoreCp === null) return '0.00';
  const pawns = scoreCp / 100;
  return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(2)}`;
}
