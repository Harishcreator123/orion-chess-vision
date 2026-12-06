import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, FlipHorizontal2, RotateCcw, ScanLine, X } from 'lucide-react';
import type { Color } from 'chess.js';
import {
  DEFAULT_BOARD_CORNERS,
  type BoardCorners,
  type Point2D,
} from '../vision/boardVision';

interface CameraCalibrationModalProps {
  isOpen: boolean;
  stream: MediaStream | null;
  userColor: Color;
  initialCorners: BoardCorners;
  initialMirrorX: boolean;
  onCancel: () => void;
  onConfirm: (corners: BoardCorners, mirrorX: boolean) => void;
}

const CORNER_LABELS = [
  'Top-Left (Opponent)',
  'Top-Right (Opponent)',
  'Bottom-Right (You)',
  'Bottom-Left (You)',
];

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function bilinearPoint(corners: BoardCorners, u: number, v: number): Point2D {
  const top = lerpPoint(corners[0], corners[1], u);
  const bottom = lerpPoint(corners[3], corners[2], u);
  return lerpPoint(top, bottom, v);
}

export const CameraCalibrationModal: React.FC<CameraCalibrationModalProps> = ({
  isOpen,
  stream,
  userColor,
  initialCorners,
  initialMirrorX,
  onCancel,
  onConfirm,
}) => {
  const [corners, setCorners] = useState<BoardCorners>(initialCorners);
  const [mirrorX, setMirrorX] = useState(initialMirrorX);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCorners(initialCorners);
    setMirrorX(initialMirrorX);
  }, [initialCorners, initialMirrorX, isOpen]);

  useEffect(() => {
    const el = videoRef.current;
    if (!isOpen || !el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => {});
    }
    return () => {
      if (el) {
        el.srcObject = null;
      }
    };
  }, [isOpen, stream]);

  const updatePointerCorner = useCallback(
    (clientX: number, clientY: number) => {
      if (draggingIdx === null || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const nx = Math.min(0.98, Math.max(0.02, (clientX - rect.left) / rect.width));
      const ny = Math.min(0.98, Math.max(0.02, (clientY - rect.top) / rect.height));
      setCorners((prev) => {
        const next: BoardCorners = [
          { ...prev[0] },
          { ...prev[1] },
          { ...prev[2] },
          { ...prev[3] },
        ];
        next[draggingIdx] = { x: nx, y: ny };
        return next;
      });
    },
    [draggingIdx]
  );

  useEffect(() => {
    if (draggingIdx === null) return;
    const handleMove = (e: PointerEvent) => {
      updatePointerCorner(e.clientX, e.clientY);
    };
    const handleUp = () => {
      setDraggingIdx(null);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [draggingIdx, updatePointerCorner]);

  const gridLines = useMemo(() => {
    const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const hStart = bilinearPoint(corners, 0, t);
      const hEnd = bilinearPoint(corners, 1, t);
      lines.push({
        x1: hStart.x * 100,
        y1: hStart.y * 100,
        x2: hEnd.x * 100,
        y2: hEnd.y * 100,
      });

      const vStart = bilinearPoint(corners, t, 0);
      const vEnd = bilinearPoint(corners, t, 1);
      lines.push({
        x1: vStart.x * 100,
        y1: vStart.y * 100,
        x2: vEnd.x * 100,
        y2: vEnd.y * 100,
      });
    }
    return lines;
  }, [corners]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md">
      <div className="glass-panel flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/20 text-cyan-300">
              <ScanLine className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                4-Corner Chessboard Calibration
              </h3>
              <p className="text-xs text-slate-400">
                Drag the 4 corner handles over the outer corners of your physical or on-screen board.
                Opponent sits at the top edge; your side ({userColor === 'w' ? 'White' : 'Black'}) sits at the bottom.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
            aria-label="Close calibration"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Live Video Preview + Interactive 4-Corner Quad */}
        <div className="relative bg-black p-4">
          <div
            ref={containerRef}
            className="relative mx-auto aspect-video max-h-[60vh] w-full overflow-hidden rounded-xl border border-white/15 bg-slate-900 select-none"
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full object-fill ${mirrorX ? '-scale-x-100' : ''}`}
            />

            {/* Projected 8x8 Grid Preview */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <polygon
                points={corners.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                fill="rgba(16, 185, 129, 0.08)"
                stroke="#22d3ee"
                strokeWidth="0.45"
              />
              {gridLines.map((ln, idx) => (
                <line
                  key={idx}
                  x1={ln.x1}
                  y1={ln.y1}
                  x2={ln.x2}
                  y2={ln.y2}
                  stroke={idx % 16 === 0 || idx === 1 ? '#22d3ee' : 'rgba(52, 211, 153, 0.55)'}
                  strokeWidth="0.26"
                />
              ))}
            </svg>

            {/* 4 Draggable Corner Handles */}
            {corners.map((pt, idx) => (
              <button
                key={idx}
                type="button"
                onPointerDown={(e) => {
                  e.preventDefault();
                  setDraggingIdx(idx);
                }}
                style={{
                  left: `${pt.x * 100}%`,
                  top: `${pt.y * 100}%`,
                }}
                title={CORNER_LABELS[idx]}
                className="group absolute -translate-x-1/2 -translate-y-1/2 cursor-grab active:cursor-grabbing"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-cyan-500 text-[10px] font-bold text-slate-950 shadow-lg transition group-hover:scale-110">
                  {idx + 1}
                </span>
                <span className="pointer-events-none absolute top-8 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-cyan-200 opacity-0 transition group-hover:opacity-100">
                  {CORNER_LABELS[idx]}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMirrorX((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                mirrorX
                  ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200'
                  : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <FlipHorizontal2 className="h-3.5 w-3.5" />
              Mirror Feed {mirrorX ? 'On' : 'Off'}
            </button>

            <button
              type="button"
              onClick={() => setCorners(DEFAULT_BOARD_CORNERS)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Grid
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-emerald-300/90">
              In-memory only • Zero storage or upload
            </span>
            <button
              type="button"
              onClick={() => onConfirm(corners, mirrorX)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-lg transition hover:brightness-110"
            >
              <Check className="h-4 w-4" />
              Lock Grid &amp; Start Live Vision
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
