import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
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
});
