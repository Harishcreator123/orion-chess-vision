import type { Color, Move, Square } from 'chess.js';

export interface Point2D {
  x: number; // normalized [0..1] in source frame
  y: number; // normalized [0..1] in source frame
}

export interface ImageDataLike {
  width: number;
  height: number;
  data: ArrayLike<number>;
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
  _mirrorX = false,
  outSize = WARPED_BOARD_SIZE
): Uint8Array {
  // Mirroring is already resolved when mapping corners in computeBoardToSourceHomography
  void _mirrorX;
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
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;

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

interface SaddlePeak {
  x: number;
  y: number;
  parity: 1 | -1;
  score: number;
}

interface CandidateEval {
  corners: BoardCorners;
  score: number;
  contrast: number;
  pairRatio: number;
}

function clamp01(v: number, min = 0.01, max = 0.99): number {
  return Math.min(max, Math.max(min, v));
}

function solveHomographyLeastSquares(
  srcPts: Array<[number, number]>,
  dstPts: Array<[number, number]>
): Float64Array | null {
  if (srcPts.length < 4 || srcPts.length !== dstPts.length) return null;

  if (srcPts.length === 4) {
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
    return new Float64Array([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]);
  }

  const ATA: number[][] = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const ATb: number[] = new Array<number>(8).fill(0);

  const addRow = (row: number[], rhs: number) => {
    for (let r = 0; r < 8; r++) {
      const rr = row[r];
      if (rr === 0) continue;
      ATb[r] += rr * rhs;
      for (let c = r; c < 8; c++) {
        ATA[r][c] += rr * row[c];
      }
    }
  };

  for (let i = 0; i < srcPts.length; i++) {
    const [x, y] = srcPts[i];
    const [u, v] = dstPts[i];
    addRow([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    addRow([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < r; c++) {
      ATA[r][c] = ATA[c][r];
    }
  }

  const h = solveLinear8(ATA, ATb);
  if (!h) return null;
  return new Float64Array([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]);
}

function projectPoint(H: Float64Array, x: number, y: number): Point2D | null {
  const denom = H[6] * x + H[7] * y + 1;
  if (Math.abs(denom) < 1e-6) return null;
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  };
}

function downsampleRgbaToGray(
  imageData: ImageDataLike,
  maxDim = 320
): { gray: Float32Array; w: number; h: number } {
  const srcW = imageData.width;
  const srcH = imageData.height;
  const data = imageData.data;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));
  const gray = new Float32Array(w * h);

  const rx = srcW / w;
  const ry = srcH / h;

  for (let y = 0; y < h; y++) {
    const sy0 = Math.min(srcH - 1, Math.floor(y * ry));
    const sy1 = Math.min(srcH - 1, Math.max(sy0, Math.floor((y + 1) * ry) - 1));
    for (let x = 0; x < w; x++) {
      const sx0 = Math.min(srcW - 1, Math.floor(x * rx));
      const sx1 = Math.min(srcW - 1, Math.max(sx0, Math.floor((x + 1) * rx) - 1));
      let sum = 0;
      let cnt = 0;
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sx = sx0; sx <= sx1; sx++) {
          const idx = (sy * srcW + sx) * 4;
          sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          cnt++;
        }
      }
      gray[y * w + x] = cnt > 0 ? sum / cnt : 0;
    }
  }

  return { gray, w, h };
}

function buildIntegralImage(gray: Float32Array, w: number, h: number): Float64Array {
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = y * w;
    const intOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[rowOff + x];
      integral[intOff + x + 1] = integral[prevOff + x + 1] + rowSum;
    }
  }
  return integral;
}

function queryBoxMean(
  integral: Float64Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number
): number {
  const x0 = Math.max(0, cx - r);
  const y0 = Math.max(0, cy - r);
  const x1 = Math.min(w - 1, cx + r);
  const y1 = Math.min(h - 1, cy + r);
  const stride = w + 1;
  const sum =
    integral[(y1 + 1) * stride + (x1 + 1)] -
    integral[y0 * stride + (x1 + 1)] -
    integral[(y1 + 1) * stride + x0] +
    integral[y0 * stride + x0];
  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  return area > 0 ? sum / area : 0;
}

function sampleGrayBilinear(
  gray: Float32Array,
  w: number,
  h: number,
  px: number,
  py: number
): number {
  const cx = Math.min(w - 1, Math.max(0, px));
  const cy = Math.min(h - 1, Math.max(0, py));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const g00 = gray[y0 * w + x0];
  const g10 = gray[y0 * w + x1];
  const g01 = gray[y1 * w + x0];
  const g11 = gray[y1 * w + x1];
  return (
    g00 * (1 - fx) * (1 - fy) +
    g10 * fx * (1 - fy) +
    g01 * (1 - fx) * fy +
    g11 * fx * fy
  );
}

function isValidConvexQuad(corners: BoardCorners): boolean {
  for (const pt of corners) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
    if (pt.x < -0.06 || pt.x > 1.06 || pt.y < -0.06 || pt.y > 1.06) return false;
  }
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 1e-4) return false;
    area2 += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(area2) * 0.5;
  return area >= 0.025;
}

function evaluateBoardCandidate(
  gray: Float32Array,
  w: number,
  h: number,
  corners: BoardCorners
): CandidateEval | null {
  if (!isValidConvexQuad(corners)) return null;

  const H = solveHomographyLeastSquares(
    [
      [0, 0],
      [8, 0],
      [8, 8],
      [0, 8],
    ],
    corners.map((p) => [p.x * w, p.y * h])
  );
  if (!H) return null;

  const sampleBoard = (bx: number, by: number): number => {
    const pt = projectPoint(H, bx, by);
    if (!pt) return 0;
    return sampleGrayBilinear(gray, w, h, pt.x, pt.y);
  };

  // Sample 4 corner-interior points per square and average the middle two to resist pieces
  const tiles = new Float32Array(64);
  let evenSum = 0;
  let oddSum = 0;
  const subBuf = [0, 0, 0, 0];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      subBuf[0] = sampleBoard(c + 0.22, r + 0.22);
      subBuf[1] = sampleBoard(c + 0.78, r + 0.22);
      subBuf[2] = sampleBoard(c + 0.22, r + 0.78);
      subBuf[3] = sampleBoard(c + 0.78, r + 0.78);
      subBuf.sort((a, b) => a - b);
      const val = (subBuf[1] + subBuf[2]) * 0.5;
      tiles[r * 8 + c] = val;
      if ((r + c) % 2 === 0) {
        evenSum += val;
      } else {
        oddSum += val;
      }
    }
  }

  const contrast = evenSum / 32 - oddSum / 32;
  if (contrast < 8) return null;

  let goodPairs = 0;
  let outerRingGood = 0;
  let outerRingTotal = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sign = (r + c) % 2 === 0 ? 1 : -1;
      const cur = tiles[r * 8 + c];
      const onOuterRing = r === 0 || r === 7 || c === 0 || c === 7;
      if (c < 7) {
        const diff = (cur - tiles[r * 8 + c + 1]) * sign;
        if (diff > 3.5) {
          goodPairs++;
          if (onOuterRing) outerRingGood++;
        }
        if (onOuterRing) outerRingTotal++;
      }
      if (r < 7) {
        const diff = (cur - tiles[(r + 1) * 8 + c]) * sign;
        if (diff > 3.5) {
          goodPairs++;
          if (onOuterRing) outerRingGood++;
        }
        if (onOuterRing) outerRingTotal++;
      }
    }
  }

  const pairRatio = goodPairs / 112;
  const outerRatio = outerRingTotal > 0 ? outerRingGood / outerRingTotal : 0;
  if (pairRatio < 0.52 || outerRatio < 0.48) return null;

  // Sharpness of alignment along all 7 interior horizontal and 7 interior vertical boundaries
  let edgeSum = 0;
  let edgeCount = 0;
  for (let r = 1; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sign = (r - 1 + c) % 2 === 0 ? 1 : -1;
      const above = sampleBoard(c + 0.5, r - 0.13);
      const below = sampleBoard(c + 0.5, r + 0.13);
      const signedDiff = Math.max(-25, Math.min(70, (above - below) * sign));
      edgeSum += signedDiff;
      edgeCount++;
    }
  }
  for (let c = 1; c < 8; c++) {
    for (let r = 0; r < 8; r++) {
      const sign = (r + c - 1) % 2 === 0 ? 1 : -1;
      const left = sampleBoard(c - 0.13, r + 0.5);
      const right = sampleBoard(c + 0.13, r + 0.5);
      const signedDiff = Math.max(-25, Math.min(70, (left - right) * sign));
      edgeSum += signedDiff;
      edgeCount++;
    }
  }
  const meanEdge = edgeCount > 0 ? edgeSum / edgeCount : 0;

  // Penalize if alternating checkerboard extends immediately outside the quad (prevents 6x6 sub-crop)
  let exteriorAlternations = 0;
  const checkExteriorStrip = (coords: Array<[number, number, number]>) => {
    for (let i = 0; i < coords.length - 1; i++) {
      const [xA, yA, pA] = coords[i];
      const [xB, yB] = coords[i + 1];
      const diff = (sampleBoard(xA, yA) - sampleBoard(xB, yB)) * pA;
      if (diff > 10) exteriorAlternations++;
    }
  };
  checkExteriorStrip(
    Array.from({ length: 8 }, (_, c) => [c + 0.5, -0.35, c % 2 === 0 ? -1 : 1])
  );
  checkExteriorStrip(
    Array.from({ length: 8 }, (_, c) => [c + 0.5, 8.35, (7 + c) % 2 === 0 ? 1 : -1])
  );
  checkExteriorStrip(
    Array.from({ length: 8 }, (_, r) => [-0.35, r + 0.5, r % 2 === 0 ? -1 : 1])
  );
  checkExteriorStrip(
    Array.from({ length: 8 }, (_, r) => [8.35, r + 0.5, (7 + r) % 2 === 0 ? 1 : -1])
  );

  const exteriorPenalty = Math.max(0, exteriorAlternations - 8) * 1.4;
  const score =
    meanEdge * 0.65 +
    contrast * 0.35 +
    pairRatio * 28 +
    outerRatio * 18 -
    exteriorPenalty;

  return { corners, score, contrast, pairRatio };
}

function detectSaddlePeaks(
  integral: Float64Array,
  w: number,
  h: number
): { peaks: SaddlePeak[]; saddleMag: Float32Array } {
  const saddleSigned = new Float32Array(w * h);
  const saddleMag = new Float32Array(w * h);
  const scales = Math.min(w, h) >= 180 ? [3, 5, 7] : [2, 4];

  for (const d of scales) {
    const pad = d + 2;
    for (let y = pad; y < h - pad; y++) {
      for (let x = pad; x < w - pad; x++) {
        const q0 = queryBoxMean(integral, w, h, x - d, y - d, 1);
        const q1 = queryBoxMean(integral, w, h, x + d, y - d, 1);
        const q2 = queryBoxMean(integral, w, h, x + d, y + d, 1);
        const q3 = queryBoxMean(integral, w, h, x - d, y + d, 1);

        const e01 = q0 - q1;
        const e12 = q2 - q1;
        const e23 = q2 - q3;
        const e30 = q0 - q3;

        const pos = Math.min(e01, e12, e23, e30);
        const neg = Math.min(-e01, -e12, -e23, -e30);
        const fineBonus =
          Math.abs(
            queryBoxMean(integral, w, h, x - 2, y - 2, 0) +
              queryBoxMean(integral, w, h, x + 2, y + 2, 0) -
              (queryBoxMean(integral, w, h, x + 2, y - 2, 0) +
                queryBoxMean(integral, w, h, x - 2, y + 2, 0))
          ) * 0.12;

        if (pos > 10 && pos + fineBonus > saddleMag[y * w + x]) {
          saddleMag[y * w + x] = pos + fineBonus;
          saddleSigned[y * w + x] = pos + fineBonus;
        } else if (neg > 10 && neg + fineBonus > saddleMag[y * w + x]) {
          saddleMag[y * w + x] = neg + fineBonus;
          saddleSigned[y * w + x] = -(neg + fineBonus);
        }
      }
    }
  }

  const peaks: SaddlePeak[] = [];
  const nmsR = 3;
  for (let y = nmsR + 2; y < h - nmsR - 2; y++) {
    for (let x = nmsR + 2; x < w - nmsR - 2; x++) {
      const mag = saddleMag[y * w + x];
      if (mag < 14) continue;
      const parity: 1 | -1 = saddleSigned[y * w + x] >= 0 ? 1 : -1;
      let isPeak = true;
      for (let dy = -nmsR; dy <= nmsR && isPeak; dy++) {
        for (let dx = -nmsR; dx <= nmsR; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nbMag = saddleMag[(y + dy) * w + (x + dx)];
          const nbParity = saddleSigned[(y + dy) * w + (x + dx)] >= 0 ? 1 : -1;
          if (nbParity === parity && (nbMag > mag || (nbMag === mag && (dy < 0 || (dy === 0 && dx < 0))))) {
            isPeak = false;
            break;
          }
        }
      }
      if (isPeak) {
        peaks.push({ x, y, parity, score: mag });
      }
    }
  }

  peaks.sort((a, b) => b.score - a.score);
  return { peaks: peaks.slice(0, 200), saddleMag };
}

function buildLatticeCandidates(
  peaks: SaddlePeak[],
  w: number,
  h: number
): BoardCorners[] {
  const candidates: BoardCorners[] = [];
  if (peaks.length < 16) return candidates;

  const minStep = Math.max(6, Math.min(w, h) * 0.025);
  const maxStep = Math.min(w, h) * 0.16;
  const maxSeeds = Math.min(36, peaks.length);
  const seenCentroids = new Set<string>();

  for (let si = 0; si < maxSeeds; si++) {
    const seed = peaks[si];
    const neighbors: Array<{ peak: SaddlePeak; dx: number; dy: number; dist: number }> = [];
    for (let ni = 0; ni < peaks.length; ni++) {
      const nb = peaks[ni];
      if (nb.parity === seed.parity) continue;
      const dx = nb.x - seed.x;
      const dy = nb.y - seed.y;
      const dist = Math.hypot(dx, dy);
      if (dist >= minStep && dist <= maxStep) {
        neighbors.push({ peak: nb, dx, dy, dist });
      }
    }
    neighbors.sort((a, b) => a.dist - b.dist);
    const shortList = neighbors.slice(0, 8);

    // Find nearly orthogonal (u, v) basis pairs
    const basisPairs: Array<{ ux: number; uy: number; vx: number; vy: number }> = [];
    for (let i = 0; i < shortList.length; i++) {
      for (let j = i + 1; j < shortList.length; j++) {
        const a = shortList[i];
        const b = shortList[j];
        const ratio = a.dist / b.dist;
        if (ratio < 0.55 || ratio > 1.8) continue;
        const cosT = Math.abs((a.dx * b.dx + a.dy * b.dy) / (a.dist * b.dist));
        if (cosT > 0.45) continue;

        let u = Math.abs(a.dx) >= Math.abs(b.dx) ? a : b;
        let v = u === a ? b : a;
        if (u.dx < 0) u = { ...u, dx: -u.dx, dy: -u.dy };
        if (v.dy < 0) v = { ...v, dx: -v.dx, dy: -v.dy };
        if (u.dx * v.dy - u.dy * v.dx <= 0) continue;
        basisPairs.push({ ux: u.dx, uy: u.dy, vx: v.dx, vy: v.dy });
        if (basisPairs.length >= 2) break;
      }
      if (basisPairs.length >= 2) break;
    }

    for (const basis of basisPairs) {
      const matched = new Map<
        string,
        { iu: number; iv: number; x: number; y: number; ux: number; uy: number; vx: number; vy: number }
      >();
      const usedPeakIdx = new Set<number>([si]);
      matched.set('0,0', {
        iu: 0,
        iv: 0,
        x: seed.x,
        y: seed.y,
        ux: basis.ux,
        uy: basis.uy,
        vx: basis.vx,
        vy: basis.vy,
      });

      const queue: string[] = ['0,0'];
      let minU = 0;
      let maxU = 0;
      let minV = 0;
      let maxV = 0;
      const avgStep = (Math.hypot(basis.ux, basis.uy) + Math.hypot(basis.vx, basis.vy)) * 0.5;
      const searchR = Math.max(4, avgStep * 0.36);

      const dirs: Array<[number, number]> = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];

      while (queue.length > 0 && matched.size < 49) {
        const key = queue.shift()!;
        const cur = matched.get(key)!;
        for (const [du, dv] of dirs) {
          const nu = cur.iu + du;
          const nv = cur.iv + dv;
          const nextMinU = Math.min(minU, nu);
          const nextMaxU = Math.max(maxU, nu);
          const nextMinV = Math.min(minV, nv);
          const nextMaxV = Math.max(maxV, nv);
          if (nextMaxU - nextMinU > 6 || nextMaxV - nextMinV > 6) continue;
          const nKey = `${nu},${nv}`;
          if (matched.has(nKey)) continue;

          const predX = cur.x + du * cur.ux + dv * cur.vx;
          const predY = cur.y + du * cur.uy + dv * cur.vy;
          const expectedParity = (Math.abs(nu + nv) % 2 === 0 ? 1 : -1) * seed.parity;

          let bestIdx = -1;
          let bestDist = searchR;
          for (let pi = 0; pi < peaks.length; pi++) {
            if (usedPeakIdx.has(pi)) continue;
            const pk = peaks[pi];
            if (pk.parity !== expectedParity) continue;
            const d = Math.hypot(pk.x - predX, pk.y - predY);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = pi;
            }
          }

          if (bestIdx >= 0) {
            const pk = peaks[bestIdx];
            usedPeakIdx.add(bestIdx);
            const nextUx =
              du !== 0 ? cur.ux * 0.55 + ((pk.x - cur.x) / du) * 0.45 : cur.ux;
            const nextUy =
              du !== 0 ? cur.uy * 0.55 + ((pk.y - cur.y) / du) * 0.45 : cur.uy;
            const nextVx =
              dv !== 0 ? cur.vx * 0.55 + ((pk.x - cur.x) / dv) * 0.45 : cur.vx;
            const nextVy =
              dv !== 0 ? cur.vy * 0.55 + ((pk.y - cur.y) / dv) * 0.45 : cur.vy;
            minU = nextMinU;
            maxU = nextMaxU;
            minV = nextMinV;
            maxV = nextMaxV;
            matched.set(nKey, {
              iu: nu,
              iv: nv,
              x: pk.x,
              y: pk.y,
              ux: nextUx,
              uy: nextUy,
              vx: nextVx,
              vy: nextVy,
            });
            queue.push(nKey);
          }
        }
      }

      const spanU = maxU - minU;
      const spanV = maxV - minV;
      if (matched.size < 16 || spanU < 3 || spanV < 3) continue;

      const nodes = Array.from(matched.values());
      const cx = Math.round(nodes.reduce((acc, n) => acc + n.x, 0) / nodes.length / 8);
      const cy = Math.round(nodes.reduce((acc, n) => acc + n.y, 0) / nodes.length / 8);
      const sigKey = `${cx},${cy},${spanU},${spanV}`;
      if (seenCentroids.has(sigKey)) continue;
      seenCentroids.add(sigKey);

      const dstPts: Array<[number, number]> = nodes.map((n) => [n.x / w, n.y / h]);
      const maxShiftU = 7 - spanU;
      const maxShiftV = 7 - spanV;

      for (let su = 1; su <= maxShiftU; su++) {
        for (let sv = 1; sv <= maxShiftV; sv++) {
          const srcPts: Array<[number, number]> = nodes.map((n) => [
            (n.iu - minU + su) / 8,
            (n.iv - minV + sv) / 8,
          ]);
          const H = solveHomographyLeastSquares(srcPts, dstPts);
          if (!H) continue;
          const tl = projectPoint(H, 0, 0);
          const tr = projectPoint(H, 1, 0);
          const br = projectPoint(H, 1, 1);
          const bl = projectPoint(H, 0, 1);
          if (tl && tr && br && bl) {
            candidates.push([tl, tr, br, bl]);
          }
        }
      }
    }
  }

  return candidates;
}

function findAxisSpansFromProfile(profile: Float32Array, len: number): Array<[number, number]> {
  let maxVal = 0;
  for (let i = 0; i < len; i++) {
    if (profile[i] > maxVal) maxVal = profile[i];
  }
  if (maxVal <= 0) return [];

  const peaks: Array<{ pos: number; val: number }> = [];
  const minVal = maxVal * 0.22;
  for (let i = 3; i < len - 3; i++) {
    const v = profile[i];
    if (v < minVal) continue;
    if (
      v >= profile[i - 1] &&
      v >= profile[i + 1] &&
      v >= profile[i - 2] &&
      v >= profile[i + 2]
    ) {
      peaks.push({ pos: i, val: v });
    }
  }

  peaks.sort((a, b) => b.val - a.val);
  const topPeaks = peaks.slice(0, 20).sort((a, b) => a.pos - b.pos);
  const scoredSpans: Array<{ start: number; end: number; score: number }> = [];

  for (let i = 0; i < topPeaks.length; i++) {
    for (let j = i + 1; j < topPeaks.length; j++) {
      const span = topPeaks[j].pos - topPeaks[i].pos;
      for (const intervals of [6, 5, 4]) {
        const step = span / intervals;
        if (step < len * 0.035 || step * 8 > len * 1.15) continue;
        for (let firstIdx = 1; firstIdx <= 7 - intervals; firstIdx++) {
          const x0 = topPeaks[i].pos - firstIdx * step;
          const x8 = x0 + 8 * step;
          if (x0 < -len * 0.05 || x8 > len * 1.05) continue;
          let hitScore = 0;
          let hits = 0;
          for (let line = 1; line <= 7; line++) {
            const target = x0 + line * step;
            let bestLine = 0;
            for (const pk of topPeaks) {
              if (Math.abs(pk.pos - target) <= step * 0.25) {
                if (pk.val > bestLine) bestLine = pk.val;
              }
            }
            if (bestLine > 0) {
              hits++;
              hitScore += bestLine;
            }
          }
          if (hits >= 5) {
            scoredSpans.push({ start: x0 / len, end: x8 / len, score: hitScore });
          }
        }
      }
    }
  }

  scoredSpans.sort((a, b) => b.score - a.score);
  const unique: Array<[number, number]> = [];
  for (const s of scoredSpans) {
    if (
      !unique.some(
        (u) => Math.abs(u[0] - s.start) < 0.025 && Math.abs(u[1] - s.end) < 0.025
      )
    ) {
      unique.push([s.start, s.end]);
      if (unique.length >= 4) break;
    }
  }
  return unique;
}

function buildProfileCandidates(
  saddleMag: Float32Array,
  w: number,
  h: number
): BoardCorners[] {
  const colProfile = new Float32Array(w);
  const rowProfile = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let rSum = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const m = saddleMag[rowOff + x];
      rSum += m;
      colProfile[x] += m;
    }
    rowProfile[y] = rSum;
  }

  const xSpans = findAxisSpansFromProfile(colProfile, w);
  const ySpans = findAxisSpansFromProfile(rowProfile, h);
  const candidates: BoardCorners[] = [];

  for (const [x0, x1] of xSpans) {
    for (const [y0, y1] of ySpans) {
      const bw = (x1 - x0) * w;
      const bh = (y1 - y0) * h;
      const ratio = bw / Math.max(1, bh);
      if (ratio < 0.55 || ratio > 1.8) continue;
      candidates.push([
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ]);
    }
  }

  return candidates;
}

function cloneCorners(c: BoardCorners): BoardCorners {
  return [{ ...c[0] }, { ...c[1] }, { ...c[2] }, { ...c[3] }];
}

function refineBoardCorners(
  gray: Float32Array,
  w: number,
  h: number,
  initial: CandidateEval
): CandidateEval {
  let best = initial;
  const steps = [0.012, 0.005, 0.002];

  for (const step of steps) {
    let improved = true;
    let passes = 0;
    while (improved && passes < 4) {
      improved = false;
      passes++;

      // Individual corner coordinate search
      for (let ci = 0; ci < 4; ci++) {
        for (const axis of ['x', 'y'] as const) {
          for (const dir of [-1, 1]) {
            const trial = cloneCorners(best.corners);
            trial[ci][axis] += dir * step;
            const res = evaluateBoardCandidate(gray, w, h, trial);
            if (res && res.score > best.score + 0.05) {
              best = res;
              improved = true;
            }
          }
        }
      }

      // Uniform edge shifts (helps expand/contract full borders cleanly)
      const edgeGroups: Array<{ indices: [number, number]; axis: 'x' | 'y' }> = [
        { indices: [0, 1], axis: 'y' },
        { indices: [2, 3], axis: 'y' },
        { indices: [0, 3], axis: 'x' },
        { indices: [1, 2], axis: 'x' },
      ];
      for (const grp of edgeGroups) {
        for (const dir of [-1, 1]) {
          const trial = cloneCorners(best.corners);
          trial[grp.indices[0]][grp.axis] += dir * step;
          trial[grp.indices[1]][grp.axis] += dir * step;
          const res = evaluateBoardCandidate(gray, w, h, trial);
          if (res && res.score > best.score + 0.05) {
            best = res;
            improved = true;
          }
        }
      }
    }
  }

  return best;
}

/**
 * Scans a live RGBA frame for an alternating 8x8 chessboard grid and returns
 * normalized [topLeft, topRight, bottomRight, bottomLeft] corner coordinates,
 * or null if no clear chessboard grid is found.
 */
export function autoDetectBoardCorners(imageData: ImageDataLike): BoardCorners | null {
  if (
    !imageData ||
    imageData.width < 32 ||
    imageData.height < 32 ||
    imageData.data.length < imageData.width * imageData.height * 4
  ) {
    return null;
  }

  const { gray, w, h } = downsampleRgbaToGray(imageData, 320);
  const integral = buildIntegralImage(gray, w, h);
  const { peaks, saddleMag } = detectSaddlePeaks(integral, w, h);

  const candidates = [
    ...buildLatticeCandidates(peaks, w, h),
    ...buildProfileCandidates(saddleMag, w, h),
  ];

  const evaluated: CandidateEval[] = [];
  for (const cand of candidates) {
    const res = evaluateBoardCandidate(gray, w, h, cand);
    if (res) evaluated.push(res);
  }

  if (evaluated.length === 0) return null;

  evaluated.sort((a, b) => b.score - a.score);
  const topCandidates = evaluated.slice(0, 2);
  let best = refineBoardCorners(gray, w, h, topCandidates[0]);
  if (topCandidates.length > 1) {
    const second = refineBoardCorners(gray, w, h, topCandidates[1]);
    if (second.score > best.score) best = second;
  }

  if (best.contrast < 12 || best.pairRatio < 0.62 || best.score < 22) {
    return null;
  }

  return [
    { x: clamp01(best.corners[0].x), y: clamp01(best.corners[0].y) },
    { x: clamp01(best.corners[1].x), y: clamp01(best.corners[1].y) },
    { x: clamp01(best.corners[2].x), y: clamp01(best.corners[2].y) },
    { x: clamp01(best.corners[3].x), y: clamp01(best.corners[3].y) },
  ];
}
