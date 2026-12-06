import type { Color, Move, Square } from 'chess.js';

export interface Point2D {
  x: number; // normalized [0..1] in source frame
  y: number; // normalized [0..1] in source frame
}

// [topLeft, topRight, bottomRight, bottomLeft] in viewer orientation (Opponent top, User bottom)
export type BoardCorners = [Point2D, Point2D, Point2D, Point2D];

export const DEFAULT_BOARD_CORNERS: BoardCorners = [
  { x: 0.22, y: 0.12 },
  { x: 0.78, y: 0.12 },
  { x: 0.78, y: 0.88 },
  { x: 0.22, y: 0.88 },
];

export const WARPED_BOARD_SIZE = 320; // 40px per square
const PATCH_GRID = 8; // 8x8 downsampled signature per square

export interface SquareSignature {
  square: Square;
  meanLuma: number;
  lumaStd: number;
  edgeEnergy: number;
  patch: Float32Array; // length 64
}

export interface SquareDiffInfo {
  square: Square;
  score: number;
}

export type DetectionStatus =
  | { kind: 'idle' }
  | {
      kind: 'settling';
      motionScore: number;
      settledFrames: number;
      requiredSettled: number;
    }
  | { kind: 'occluded'; changedCount: number }
  | { kind: 'tracking'; topMove?: string; confidence: number; changedCount: number }
  | {
      kind: 'detected';
      move: Move;
      confidence: number;
      squareDiffs: SquareDiffInfo[];
    };

/**
 * Solves 8x8 linear system Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, idx) => [...row, b[idx]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-9) return null;
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes 3x3 projective homography mapping canonical warped board [0..W, 0..W]
 * to pixel coordinates in the source video frame (size srcW x srcH).
 */
export function computeBoardToSourceHomography(
  corners: BoardCorners,
  srcW: number,
  srcH: number,
  warpedSize = WARPED_BOARD_SIZE,
  mirrorX = false
): Float64Array | null {
  const srcPts: Array<[number, number]> = [
    [0, 0],
    [warpedSize, 0],
    [warpedSize, warpedSize],
    [0, warpedSize],
  ];

  const dstPts: Array<[number, number]> = corners.map((pt) => {
    const nx = mirrorX ? 1 - pt.x : pt.x;
    return [nx * srcW, pt.y * srcH];
  });

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const [x, y] = srcPts[i];
    const [u, v] = dstPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinear8(A, b);
  if (!h) return null;
  return new Float64Array([h[0], h1At(h), h[2], h[3], h[4], h[5], h[6], h[7], 1]);
}

function h1At(h: number[]): number {
  return h[1];
}

/**
 * Warps a source RGBA frame onto a 320x320 top-down grayscale board buffer
 * using bilinear sub-pixel interpolation to prevent micro-jitter pixel snapping.
 */
export function warpFrameToBoardGray(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  homography: Float64Array,
  mirrorX = false,
  outSize = WARPED_BOARD_SIZE
): Uint8Array {
  const out = new Uint8Array(outSize * outSize);
  const [h0, h1, h2, h3, h4, h5, h6, h7] = homography;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  const sampleLuma = (ix: number, iy: number): number => {
    const idx = (iy * srcW + ix) * 4;
    return 0.299 * srcRgba[idx] + 0.587 * srcRgba[idx + 1] + 0.114 * srcRgba[idx + 2];
  };

  for (let y = 0; y < outSize; y++) {
    for (let x = 0; x < outSize; x++) {
      const denom = h6 * x + h7 * y + 1;
      if (Math.abs(denom) < 1e-6) continue;
      let sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;
      if (mirrorX) sx = maxX - sx;

      if (sx < 0 || sx >= maxX || sy < 0 || sy >= maxY) {
        const cx = Math.min(maxX, Math.max(0, Math.round(sx)));
        const cy = Math.min(maxY, Math.max(0, Math.round(sy)));
        out[y * outSize + x] =
          sx < -1 || sx > srcW || sy < -1 || sy > srcH
            ? 0
            : Math.round(sampleLuma(cx, cy));
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);

      const l00 = sampleLuma(x0, y0);
      const l10 = sampleLuma(x1, y0);
      const l01 = sampleLuma(x0, y1);
      const l11 = sampleLuma(x1, y1);

      const luma =
        l00 * (1 - fx) * (1 - fy) +
        l10 * fx * (1 - fy) +
        l01 * (1 - fx) * fy +
        l11 * fx * fy;

      out[y * outSize + x] = Math.min(255, Math.max(0, Math.round(luma)));
    }
  }
  return out;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

export function displayCellToSquare(row: number, col: number, userColor: Color): Square {
  if (userColor === 'w') {
    const file = FILES[col];
    const rank = 8 - row;
    return `${file}${rank}` as Square;
  }
  const file = FILES[7 - col];
  const rank = row + 1;
  return `${file}${rank}` as Square;
}

/**
 * Extracts per-square invariant structural signatures from a warped 320x320 board frame.
 */
export function extractBoardSignatures(
  warpedGray: Uint8Array,
  userColor: Color,
  boardSize = WARPED_BOARD_SIZE
): SquareSignature[] {
  const sqPx = boardSize / 8; // 40
  const margin = Math.floor(sqPx * 0.2); // 8px border ignored -> 24x24 center
  const inner = sqPx - margin * 2; // 24
  const step = inner / PATCH_GRID; // 3px per patch cell

  const signatures: SquareSignature[] = [];

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = displayCellToSquare(row, col, userColor);
      const x0 = col * sqPx + margin;
      const y0 = row * sqPx + margin;

      let sumLuma = 0;
      let sumLumaSq = 0;
      let sumEdge = 0;
      let count = 0;

      for (let py = 0; py < inner; py++) {
        const gy = y0 + py;
        for (let px = 0; px < inner; px++) {
          const gx = x0 + px;
          const val = warpedGray[gy * boardSize + gx];
          const right = warpedGray[gy * boardSize + Math.min(boardSize - 1, gx + 1)];
          const down = warpedGray[Math.min(boardSize - 1, gy + 1) * boardSize + gx];
          sumLuma += val;
          sumLumaSq += val * val;
          sumEdge += Math.abs(val - right) + Math.abs(val - down);
          count++;
        }
      }

      const meanLuma = count > 0 ? sumLuma / count : 0;
      const variance = count > 0 ? Math.max(0, sumLumaSq / count - meanLuma * meanLuma) : 0;
      const lumaStd = Math.sqrt(variance);

      const patch = new Float32Array(PATCH_GRID * PATCH_GRID);
      for (let pr = 0; pr < PATCH_GRID; pr++) {
        for (let pc = 0; pc < PATCH_GRID; pc++) {
          let cellSum = 0;
          let cellCnt = 0;
          const syStart = Math.floor(y0 + pr * step);
          const syEnd = Math.floor(y0 + (pr + 1) * step);
          const sxStart = Math.floor(x0 + pc * step);
          const sxEnd = Math.floor(x0 + (pc + 1) * step);
          for (let yy = syStart; yy < syEnd; yy++) {
            for (let xx = sxStart; xx < sxEnd; xx++) {
              cellSum += warpedGray[yy * boardSize + xx];
              cellCnt++;
            }
          }
          patch[pr * PATCH_GRID + pc] = cellCnt > 0 ? cellSum / cellCnt : 0;
        }
      }

      signatures.push({
        square,
        meanLuma,
        lumaStd,
        edgeEnergy: count > 0 ? sumEdge / count : 0,
        patch,
      });
    }
  }

  return signatures;
}

function getExpectedChangedSquares(move: Move): Square[] {
  const squares: Square[] = [move.from, move.to];
  if (move.flags.includes('e')) {
    squares.push(`${move.to[0]}${move.from[1]}` as Square);
  } else if (move.flags.includes('k')) {
    const rank = move.from[1];
    squares.push(`h${rank}` as Square, `f${rank}` as Square);
  } else if (move.flags.includes('q')) {
    const rank = move.from[1];
    squares.push(`a${rank}` as Square, `d${rank}` as Square);
  }
  return squares;
}

/**
 * Estimates robust affine luminance normalization (curr ≈ scale * base + offset)
 * from the lowest-variance squares across the 8x8 grid so ambient flicker,
 * shadow drift, and webcam auto-exposure shifts cancel out cleanly.
 */
function estimateGridLuminanceModel(
  baseline: SquareSignature[],
  current: SquareSignature[]
): { scale: number; offset: number } {
  const pairs: Array<{ b: number; c: number; delta: number }> = [];
  for (let i = 0; i < 64; i++) {
    const b = baseline[i].meanLuma;
    const c = current[i].meanLuma;
    pairs.push({ b, c, delta: Math.abs(c - b) });
  }
  // Use the calmest 60% of squares (at least 38 squares) so moved pieces never skew exposure fit
  pairs.sort((a, b) => a.delta - b.delta);
  const calm = pairs.slice(0, Math.max(32, Math.floor(pairs.length * 0.6)));

  let meanB = 0;
  let meanC = 0;
  for (const p of calm) {
    meanB += p.b;
    meanC += p.c;
  }
  meanB /= calm.length;
  meanC /= calm.length;

  let cov = 0;
  let varB = 0;
  for (const p of calm) {
    const db = p.b - meanB;
    const dc = p.c - meanC;
    cov += db * dc;
    varB += db * db;
  }

  const rawScale = varB > 16 ? cov / varB : 1.0;
  const scale = Math.min(1.5, Math.max(0.65, rawScale));
  const rawOffset = meanC - scale * meanB;
  const offset = Math.min(45, Math.max(-45, rawOffset));
  return { scale, offset };
}

/**
 * Measures inter-frame pixel motion between two consecutive frames after
 * normalizing luminance, returning mean and peak normalized change [0..1].
 */
export function computeInterFrameMotion(
  prevFrame: SquareSignature[],
  currentFrame: SquareSignature[]
): { meanMotion: number; peakMotion: number; movingSquares: number } {
  const { scale, offset } = estimateGridLuminanceModel(prevFrame, currentFrame);
  let totalMotion = 0;
  let peakMotion = 0;
  let movingSquares = 0;

  for (let i = 0; i < 64; i++) {
    const p = prevFrame[i];
    const c = currentFrame[i];
    let sad = 0;
    for (let k = 0; k < p.patch.length; k++) {
      const aligned = p.patch[k] * scale + offset;
      sad += Math.abs(c.patch[k] - aligned);
    }
    const meanSad = sad / p.patch.length;
    const edgeDelta = Math.abs(c.edgeEnergy - p.edgeEnergy * scale);
    const sqMotion = Math.min(1, (meanSad / 48.0) * 0.7 + (edgeDelta / 14.0) * 0.3);
    totalMotion += sqMotion;
    if (sqMotion > peakMotion) peakMotion = sqMotion;
    if (sqMotion >= 0.085) movingSquares++;
  }

  return {
    meanMotion: totalMotion / 64,
    peakMotion,
    movingSquares,
  };
}

/**
 * Compares two 64-square signature arrays with sub-grid affine luminance
 * normalization, returning per-square normalized change scores in [0..1].
 */
export function computeSquareDiffs(
  baseline: SquareSignature[],
  current: SquareSignature[]
): Map<Square, number> {
  const { scale, offset } = estimateGridLuminanceModel(baseline, current);

  const diffs = new Map<Square, number>();
  for (let i = 0; i < 64; i++) {
    const base = baseline[i];
    const curr = current[i];
    const cellDiffs = new Float32Array(base.patch.length);
    let sad = 0;
    for (let k = 0; k < base.patch.length; k++) {
      const normalizedBase = base.patch[k] * scale + offset;
      const d = Math.abs(curr.patch[k] - normalizedBase);
      cellDiffs[k] = d;
      sad += d;
    }
    cellDiffs.sort();
    const topKStart = Math.floor(cellDiffs.length * 0.75);
    let topKSum = 0;
    for (let k = topKStart; k < cellDiffs.length; k++) {
      topKSum += cellDiffs[k];
    }
    const topQuarterSad = topKSum / Math.max(1, cellDiffs.length - topKStart);
    const meanSad = sad / base.patch.length; // 0..255
    const edgeDelta = Math.abs(curr.edgeEnergy - base.edgeEnergy * scale);
    const stdDelta = Math.abs(curr.lumaStd - base.lumaStd * scale);
    const combined =
      (meanSad / 48.0) * 0.32 +
      (topQuarterSad / 36.0) * 0.34 +
      (edgeDelta / 12.0) * 0.36 +
      (stdDelta / 22.0) * 0.14;
    diffs.set(base.square, Math.min(1, Math.max(0, combined)));
  }

  return diffs;
}

/**
 * Matches frame changes strictly against legal chess.js moves so hands, shadows,
 * cursor sweeps, and impossible square transitions are ignored cleanly.
 */
export function matchLegalMoveFromDiffs(
  diffs: Map<Square, number>,
  legalMoves: Move[]
): {
  occluded: boolean;
  changedCount: number;
  bestMove: Move | null;
  confidence: number;
} {
  let changedCount = 0;
  for (const score of diffs.values()) {
    if (score >= 0.16) changedCount++;
  }

  // More than 6 changed squares means hand/arm/cursor/camera obstruction
  if (changedCount > 6) {
    return { occluded: true, changedCount, bestMove: null, confidence: 0 };
  }

  if (changedCount < 2 || legalMoves.length === 0) {
    return { occluded: false, changedCount, bestMove: null, confidence: 0 };
  }

  let bestMove: Move | null = null;
  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestMinDiff = 0;

  for (const move of legalMoves) {
    const expected = getExpectedChangedSquares(move);
    const expectedSet = new Set(expected);

    let sumExpected = 0;
    let minExpected = Infinity;
    for (const sq of expected) {
      const d = diffs.get(sq) ?? 0;
      sumExpected += d;
      if (d < minExpected) minExpected = d;
    }
    const avgExpected = sumExpected / expected.length;

    let unexpectedSum = 0;
    let unexpectedCount = 0;
    for (const [sq, d] of diffs.entries()) {
      if (!expectedSet.has(sq) && d > 0.14) {
        unexpectedSum += d;
        unexpectedCount++;
      }
    }

    const noisePenalty = unexpectedSum * 0.5 + unexpectedCount * 0.09;
    const score = minExpected * 0.55 + avgExpected * 0.45 - noisePenalty;

    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestMove = move;
      bestMinDiff = minExpected;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  if (!bestMove || bestMinDiff < 0.15 || bestScore < 0.2) {
    return { occluded: false, changedCount, bestMove: null, confidence: 0 };
  }

  const margin = secondScore === -Infinity ? 0.25 : bestScore - secondScore;
  if (margin < 0.04) {
    return { occluded: false, changedCount, bestMove: null, confidence: 0 };
  }

  const confidence = Math.min(1, Math.max(0, bestScore * 1.45));
  return { occluded: false, changedCount, bestMove, confidence };
}

const MOTION_MEAN_THRESHOLD = 0.032;
const MOTION_PEAK_THRESHOLD = 0.11;

export class TemporalMoveDetector {
  private baseline: SquareSignature[] | null = null;
  private lastFrame: SquareSignature[] | null = null;
  private settledFrames = 0;
  private candidateUci: string | null = null;
  private candidateHits = 0;
  private readonly requiredSettledFrames: number;
  private readonly requiredConsensusHits: number;

  constructor(requiredSettledFrames = 4, requiredConsensusHits = 1) {
    this.requiredSettledFrames = requiredSettledFrames;
    this.requiredConsensusHits = requiredConsensusHits;
  }

  setBaseline(signatures: SquareSignature[]): void {
    this.baseline = signatures;
    this.lastFrame = signatures;
    this.settledFrames = 0;
    this.candidateUci = null;
    this.candidateHits = 0;
  }

  hasBaseline(): boolean {
    return this.baseline !== null;
  }

  resetCandidate(): void {
    this.candidateUci = null;
    this.candidateHits = 0;
  }

  processSignatures(
    current: SquareSignature[],
    legalMoves: Move[]
  ): DetectionStatus {
    if (!this.baseline) {
      return { kind: 'idle' };
    }

    // Step 1: Motion-Settled Frame Consensus check against immediately preceding frame
    if (this.lastFrame) {
      const motion = computeInterFrameMotion(this.lastFrame, current);
      this.lastFrame = current;

      if (
        motion.meanMotion > MOTION_MEAN_THRESHOLD ||
        motion.peakMotion > MOTION_PEAK_THRESHOLD ||
        motion.movingSquares >= 3
      ) {
        this.settledFrames = 0;
        this.resetCandidate();
        return {
          kind: 'settling',
          motionScore: motion.meanMotion,
          settledFrames: 0,
          requiredSettled: this.requiredSettledFrames,
        };
      }

      this.settledFrames++;
      if (this.settledFrames < this.requiredSettledFrames) {
        return {
          kind: 'settling',
          motionScore: motion.meanMotion,
          settledFrames: this.settledFrames,
          requiredSettled: this.requiredSettledFrames,
        };
      }
    } else {
      this.lastFrame = current;
      this.settledFrames = 1;
      if (this.settledFrames < this.requiredSettledFrames) {
        return {
          kind: 'settling',
          motionScore: 0,
          settledFrames: this.settledFrames,
          requiredSettled: this.requiredSettledFrames,
        };
      }
    }

    // Step 2: Frame is motion-settled for >= 4 consecutive calm frames; evaluate delta vs baseline
    const diffs = computeSquareDiffs(this.baseline, current);
    const match = matchLegalMoveFromDiffs(diffs, legalMoves);

    if (match.occluded) {
      this.resetCandidate();
      return { kind: 'occluded', changedCount: match.changedCount };
    }

    if (!match.bestMove) {
      this.resetCandidate();
      return {
        kind: 'tracking',
        confidence: 0,
        changedCount: match.changedCount,
      };
    }

    const uci = `${match.bestMove.from}${match.bestMove.to}${match.bestMove.promotion ?? ''}`;
    if (this.candidateUci === uci) {
      this.candidateHits++;
    } else {
      this.candidateUci = uci;
      this.candidateHits = 1;
    }

    if (this.candidateHits >= this.requiredConsensusHits) {
      this.baseline = current;
      this.lastFrame = current;
      this.settledFrames = 0;
      this.resetCandidate();
      const squareDiffs: SquareDiffInfo[] = Array.from(diffs.entries())
        .map(([square, score]) => ({ square, score }))
        .sort((a, b) => b.score - a.score);
      return {
        kind: 'detected',
        move: match.bestMove,
        confidence: match.confidence,
        squareDiffs,
      };
    }

    return {
      kind: 'tracking',
      topMove: match.bestMove.san,
      confidence: match.confidence,
      changedCount: match.changedCount,
    };
  }
}
