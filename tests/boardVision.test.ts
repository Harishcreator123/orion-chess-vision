import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  autoDetectBoardCorners,
  computeBoardToSourceHomography,
  extractBoardSignatures,
  TemporalMoveDetector,
  WARPED_BOARD_SIZE,
  warpFrameToBoardGray,
  type BoardCorners,
} from '../src/vision/boardVision';

/**
 * Renders a synthetic 640x360 RGBA board image inside normalized corners
 * so we can test the homography + legal-move CV detector deterministically.
 */
function renderSyntheticBoardFrame(
  chess: Chess,
  corners: BoardCorners,
  width = 640,
  height = 360,
  occludeAll = false
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bx0 = Math.round(corners[0].x * width);
  const by0 = Math.round(corners[0].y * height);
  const bx1 = Math.round(corners[2].x * width);
  const by1 = Math.round(corners[2].y * height);
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  const sqW = bw / 8;
  const sqH = bh / 8;

  const board = chess.board();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      let val = 24;

      if (x >= bx0 && x < bx1 && y >= by0 && y < by1) {
        if (occludeAll) {
          val = 145;
        } else {
          const col = Math.min(7, Math.floor((x - bx0) / sqW));
          const row = Math.min(7, Math.floor((y - by0) / sqH));
          const isLight = (row + col) % 2 === 0;
          val = isLight ? 232 : 118;

          const piece = board[row]?.[col];
          if (piece) {
            const cx = bx0 + (col + 0.5) * sqW;
            const cy = by0 + (row + 0.5) * sqH;
            const dist = Math.hypot(x - cx, y - cy);
            if (dist < Math.min(sqW, sqH) * 0.34) {
              val = piece.color === 'w' ? 250 : 28;
            }
          }
        }
      }

      rgba[idx] = val;
      rgba[idx + 1] = val;
      rgba[idx + 2] = val;
      rgba[idx + 3] = 255;
    }
  }

  return rgba;
}

describe('Camera Perspective Homography & Motion-Settled Detector', () => {
  it('pauses evaluation during motion/occlusion, stabilizes over 4 consecutive low-motion frames, and detects legal move e2->e4', () => {
    const corners: BoardCorners = [
      { x: 0.2, y: 0.1 },
      { x: 0.8, y: 0.1 },
      { x: 0.8, y: 0.9 },
      { x: 0.2, y: 0.9 },
    ];
    const W = 640;
    const H_PX = 360;
    const H = computeBoardToSourceHomography(corners, W, H_PX, WARPED_BOARD_SIZE, false)!;
    expect(H).not.toBeNull();

    const chess = new Chess();
    const initialRgba = renderSyntheticBoardFrame(chess, corners, W, H_PX);
    const initialGray = warpFrameToBoardGray(initialRgba, W, H_PX, H, false, WARPED_BOARD_SIZE);
    const baselineSigs = extractBoardSignatures(initialGray, 'w', WARPED_BOARD_SIZE);

    const detector = new TemporalMoveDetector(4, 1);
    detector.setBaseline(baselineSigs);

    const legalMoves = chess.moves({ verbose: true });

    // Hand/cursor occlusion frame produces high inter-frame motion -> pauses diff evaluation ('settling')
    const occludedRgba = renderSyntheticBoardFrame(chess, corners, W, H_PX, true);
    const occludedGray = warpFrameToBoardGray(occludedRgba, W, H_PX, H, false, WARPED_BOARD_SIZE);
    const occludedSigs = extractBoardSignatures(occludedGray, 'w', WARPED_BOARD_SIZE);
    const occStatus = detector.processSignatures(occludedSigs, legalMoves);
    expect(occStatus.kind).toBe('settling');

    // Play e2->e4 on synthetic board
    const nextChess = new Chess();
    nextChess.move('e4');
    const afterRgba = renderSyntheticBoardFrame(nextChess, corners, W, H_PX);
    const afterGray = warpFrameToBoardGray(afterRgba, W, H_PX, H, false, WARPED_BOARD_SIZE);
    const afterSigs = extractBoardSignatures(afterGray, 'w', WARPED_BOARD_SIZE);

    // Transition frame from occluded -> afterSigs has motion (0/4 settled), then 4 calm frames
    const f0 = detector.processSignatures(afterSigs, legalMoves);
    expect(f0.kind).toBe('settling');
    const f1 = detector.processSignatures(afterSigs, legalMoves);
    expect(f1.kind).toBe('settling');
    const f2 = detector.processSignatures(afterSigs, legalMoves);
    expect(f2.kind).toBe('settling');
    const f3 = detector.processSignatures(afterSigs, legalMoves);
    expect(f3.kind).toBe('settling');

    const f4 = detector.processSignatures(afterSigs, legalMoves);
    expect(f4.kind).toBe('detected');
    if (f4.kind === 'detected') {
      expect(f4.move.san).toBe('e4');
      expect(f4.move.from).toBe('e2');
      expect(f4.move.to).toBe('e4');
    }
  });

  it('ignores ambient screen luminance flicker without false move triggers', () => {
    const corners: BoardCorners = [
      { x: 0.2, y: 0.1 },
      { x: 0.8, y: 0.1 },
      { x: 0.8, y: 0.9 },
      { x: 0.2, y: 0.9 },
    ];
    const W = 640;
    const H_PX = 360;
    const H = computeBoardToSourceHomography(corners, W, H_PX, WARPED_BOARD_SIZE, false)!;

    const chess = new Chess();
    const initialRgba = renderSyntheticBoardFrame(chess, corners, W, H_PX);
    const initialGray = warpFrameToBoardGray(initialRgba, W, H_PX, H, false, WARPED_BOARD_SIZE);
    const baselineSigs = extractBoardSignatures(initialGray, 'w', WARPED_BOARD_SIZE);

    // Simulate +22 ambient screen flicker uniformly across frame
    const brightRgba = new Uint8ClampedArray(initialRgba.length);
    for (let i = 0; i < initialRgba.length; i += 4) {
      brightRgba[i] = Math.min(255, initialRgba[i] + 22);
      brightRgba[i + 1] = Math.min(255, initialRgba[i + 1] + 22);
      brightRgba[i + 2] = Math.min(255, initialRgba[i + 2] + 22);
      brightRgba[i + 3] = 255;
    }
    const brightGray = warpFrameToBoardGray(brightRgba, W, H_PX, H, false, WARPED_BOARD_SIZE);
    const brightSigs = extractBoardSignatures(brightGray, 'w', WARPED_BOARD_SIZE);

    const detector = new TemporalMoveDetector(4, 1);
    detector.setBaseline(baselineSigs);
    const legalMoves = chess.moves({ verbose: true });

    let detected = false;
    for (let i = 0; i < 6; i++) {
      const res = detector.processSignatures(brightSigs, legalMoves);
      if (res.kind === 'detected') detected = true;
    }
    expect(detected).toBe(false);
  });

  it('supports mirrored webcam feed (mirrorX = true) without double-inverting board coordinates', () => {
    const screenCorners: BoardCorners = [
      { x: 0.12, y: 0.12 },
      { x: 0.62, y: 0.12 },
      { x: 0.62, y: 0.88 },
      { x: 0.12, y: 0.88 },
    ];
    const W = 640;
    const H_PX = 360;
    const H = computeBoardToSourceHomography(screenCorners, W, H_PX, WARPED_BOARD_SIZE, true)!;
    expect(H).not.toBeNull();

    // Flip horizontally to simulate raw unmirrored camera pixels when CSS mirrorX (-scale-x-100) shows screenCorners
    const flipRgba = (src: Uint8ClampedArray) => {
      const out = new Uint8ClampedArray(src.length);
      for (let y = 0; y < H_PX; y++) {
        for (let x = 0; x < W; x++) {
          const si = (y * W + (W - 1 - x)) * 4;
          const di = (y * W + x) * 4;
          out[di] = src[si];
          out[di + 1] = src[si + 1];
          out[di + 2] = src[si + 2];
          out[di + 3] = 255;
        }
      }
      return out;
    };

    const chess = new Chess();
    const rawInit = flipRgba(renderSyntheticBoardFrame(chess, screenCorners, W, H_PX));
    const initGray = warpFrameToBoardGray(rawInit, W, H_PX, H, true, WARPED_BOARD_SIZE);
    const baseSigs = extractBoardSignatures(initGray, 'w', WARPED_BOARD_SIZE);

    const nextChess = new Chess();
    nextChess.move('d4');
    const rawAfter = flipRgba(renderSyntheticBoardFrame(nextChess, screenCorners, W, H_PX));
    const afterGray = warpFrameToBoardGray(rawAfter, W, H_PX, H, true, WARPED_BOARD_SIZE);
    const afterSigs = extractBoardSignatures(afterGray, 'w', WARPED_BOARD_SIZE);

    const detector = new TemporalMoveDetector(4, 1);
    detector.setBaseline(baseSigs);
    const legalMoves = chess.moves({ verbose: true });

    let detectedSan: string | null = null;
    for (let i = 0; i < 6; i++) {
      const res = detector.processSignatures(afterSigs, legalMoves);
      if (res.kind === 'detected') detectedSan = res.move.san;
    }
    expect(detectedSan).toBe('d4');
  });
});

/**
 * Renders a perspective-projected (arbitrary convex quad) synthetic chessboard
 * inside an RGBA frame to test autoDetectBoardCorners on tilted & portrait views.
 */
function renderPerspectiveBoardFrame(
  chess: Chess,
  corners: BoardCorners,
  width: number,
  height: number
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 18;
    rgba[i + 1] = 24;
    rgba[i + 2] = 36;
    rgba[i + 3] = 255;
  }

  // Inverse homography from source pixel -> [0..8, 0..8] board space
  const invH = computeBoardToSourceHomography(corners, width, height, 8, false);
  if (!invH) return rgba;

  // Invert 3x3 homography for pixel -> board lookup
  const [a, b, c, d, e, f, g, h, i] = invH;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const Hc = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return rgba;

  const board = chess.board();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const denom = C * x + F * y + I;
      if (Math.abs(denom) < 1e-9) continue;
      const bx = (A * x + D * y + G) / denom;
      const by = (B * x + E * y + Hc) / denom;
      if (bx < 0 || bx >= 8 || by < 0 || by >= 8) continue;

      const col = Math.min(7, Math.floor(bx));
      const row = Math.min(7, Math.floor(by));
      const isLight = (row + col) % 2 === 0;
      let val = isLight ? 236 : 114;

      const piece = board[row]?.[col];
      if (piece) {
        const dist = Math.hypot(bx - (col + 0.5), by - (row + 0.5));
        if (dist < 0.3) {
          val = piece.color === 'w' ? 252 : 26;
        }
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = val;
      rgba[idx + 1] = val;
      rgba[idx + 2] = val;
    }
  }

  return rgba;
}

describe('autoDetectBoardCorners (One-Tap 8x8 Chessboard Corner Detector)', () => {
  it('snaps corners accurately on a landscape 640x360 frame with pieces', () => {
    const expected: BoardCorners = [
      { x: 0.24, y: 0.14 },
      { x: 0.74, y: 0.14 },
      { x: 0.74, y: 0.86 },
      { x: 0.24, y: 0.86 },
    ];
    const chess = new Chess();
    const rgba = renderPerspectiveBoardFrame(chess, expected, 640, 360);
    const detected = autoDetectBoardCorners({ width: 640, height: 360, data: rgba });

    expect(detected).not.toBeNull();
    if (detected) {
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(detected[i].x - expected[i].x)).toBeLessThan(0.02);
        expect(Math.abs(detected[i].y - expected[i].y)).toBeLessThan(0.02);
      }
    }
  });

  it('snaps corners accurately on a portrait 360x640 mobile camera frame', () => {
    const expected: BoardCorners = [
      { x: 0.1, y: 0.25 },
      { x: 0.9, y: 0.25 },
      { x: 0.9, y: 0.72 },
      { x: 0.1, y: 0.72 },
    ];
    const chess = new Chess();
    chess.move('e4');
    chess.move('c5');
    const rgba = renderPerspectiveBoardFrame(chess, expected, 360, 640);
    const detected = autoDetectBoardCorners({ width: 360, height: 640, data: rgba });

    expect(detected).not.toBeNull();
    if (detected) {
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(detected[i].x - expected[i].x)).toBeLessThan(0.02);
        expect(Math.abs(detected[i].y - expected[i].y)).toBeLessThan(0.02);
      }
    }
  });

  it('snaps corners accurately onto a perspective-tilted trapezoid chessboard', () => {
    const expected: BoardCorners = [
      { x: 0.28, y: 0.18 },
      { x: 0.72, y: 0.2 },
      { x: 0.82, y: 0.84 },
      { x: 0.18, y: 0.82 },
    ];
    const chess = new Chess();
    const rgba = renderPerspectiveBoardFrame(chess, expected, 640, 360);
    const detected = autoDetectBoardCorners({ width: 640, height: 360, data: rgba });

    expect(detected).not.toBeNull();
    if (detected) {
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(detected[i].x - expected[i].x)).toBeLessThan(0.025);
        expect(Math.abs(detected[i].y - expected[i].y)).toBeLessThan(0.025);
      }
    }
  });

  it('returns null when no 8x8 chessboard is visible in the frame', () => {
    const width = 320;
    const height = 240;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const val = (x + y) % 255;
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
        rgba[idx + 3] = 255;
      }
    }
    expect(autoDetectBoardCorners({ width, height, data: rgba })).toBeNull();
  });
});
