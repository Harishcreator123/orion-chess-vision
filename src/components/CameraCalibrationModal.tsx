import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  FlipHorizontal2,
  RotateCcw,
  ScanLine,
  Sparkles,
  X,
} from 'lucide-react';
import type { Color } from 'chess.js';
import {
  autoDetectBoardCorners,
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

const LOUPE_SIZE = 128;
const LOUPE_ZOOM = 2.5;
const LOUPE_FRAME_H = LOUPE_SIZE + 30;
const DETECT_MAX_DIM = 640;

function getCornerSquares(userColor: Color): [string, string, string, string] {
  return userColor === 'w'
    ? ['a8', 'h8', 'h1', 'a1']
    : ['h1', 'a1', 'a8', 'h8'];
}

function getCornerLabels(userColor: Color): [string, string, string, string] {
  const sq = getCornerSquares(userColor);
  return [
    `Top-Left • ${sq[0]} (Opponent)`,
    `Top-Right • ${sq[1]} (Opponent)`,
    `Bottom-Right • ${sq[2]} (You)`,
    `Bottom-Left • ${sq[3]} (You)`,
  ];
}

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
  const [videoDims, setVideoDims] = useState<{ width: number; height: number }>({
    width: 16,
    height: 9,
  });
  const [detectFeedback, setDetectFeedback] = useState<{
    kind: 'success' | 'warn';
    text: string;
  } | null>(null);
  const [loupePos, setLoupePos] = useState<{ left: number; top: number } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cornersRef = useRef<BoardCorners>(corners);

  useEffect(() => {
    cornersRef.current = corners;
  }, [corners]);

  const cornerSquares = useMemo(() => getCornerSquares(userColor), [userColor]);
  const cornerLabels = useMemo(() => getCornerLabels(userColor), [userColor]);

  useEffect(() => {
    setCorners(initialCorners);
    setMirrorX(initialMirrorX);
    setDetectFeedback(null);
    setDraggingIdx(null);
  }, [initialCorners, initialMirrorX, isOpen]);

  const syncVideoDims = useCallback(() => {
    const el = videoRef.current;
    if (!el || el.videoWidth <= 0 || el.videoHeight <= 0) return;
    setVideoDims((prev) =>
      prev.width === el.videoWidth && prev.height === el.videoHeight
        ? prev
        : { width: el.videoWidth, height: el.videoHeight }
    );
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    if (!isOpen || !el) return;
    if (stream) {
      const trackSettings = stream.getVideoTracks()[0]?.getSettings();
      if (
        trackSettings?.width &&
        trackSettings?.height &&
        trackSettings.width > 0 &&
        trackSettings.height > 0
      ) {
        setVideoDims({ width: trackSettings.width, height: trackSettings.height });
      }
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
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.min(0.99, Math.max(0.01, (clientX - rect.left) / rect.width));
      const ny = Math.min(0.99, Math.max(0.01, (clientY - rect.top) / rect.height));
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
      e.preventDefault();
      updatePointerCorner(e.clientX, e.clientY);
    };
    const handleUp = () => {
      setDraggingIdx(null);
    };
    window.addEventListener('pointermove', handleMove, { passive: false });
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [draggingIdx, updatePointerCorner]);

  // Compute screen-clamped loupe anchor above the active handle (or below if near top edge)
  useEffect(() => {
    if (draggingIdx === null || !containerRef.current) {
      setLoupePos(null);
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    const pt = corners[draggingIdx];
    const handleClientX = rect.left + pt.x * rect.width;
    const handleClientY = rect.top + pt.y * rect.height;

    const left = Math.min(
      window.innerWidth - LOUPE_SIZE - 10,
      Math.max(10, handleClientX - LOUPE_SIZE / 2)
    );
    const preferredTop = handleClientY - LOUPE_FRAME_H - 34;
    const top =
      preferredTop >= 10
        ? preferredTop
        : Math.min(window.innerHeight - LOUPE_FRAME_H - 10, handleClientY + 38);

    setLoupePos({ left, top });
  }, [corners, draggingIdx]);

  // Render live 2.5x Precision Magnifier Loupe with crosshairs while dragging
  useEffect(() => {
    if (draggingIdx === null) return;
    let rafId = 0;

    const drawLoupe = () => {
      const canvas = loupeCanvasRef.current;
      const video = videoRef.current;
      const container = containerRef.current;
      if (canvas && video && container) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const targetPx = Math.round(LOUPE_SIZE * dpr);
        if (canvas.width !== targetPx || canvas.height !== targetPx) {
          canvas.width = targetPx;
          canvas.height = targetPx;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.fillStyle = '#020617';
          ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);

          const rect = container.getBoundingClientRect();
          const vw = video.videoWidth;
          const vh = video.videoHeight;

          if (
            video.readyState >= 2 &&
            vw > 0 &&
            vh > 0 &&
            rect.width > 0 &&
            rect.height > 0
          ) {
            const pt = cornersRef.current[draggingIdx];
            const srcSampleW = (LOUPE_SIZE / LOUPE_ZOOM) * (vw / rect.width);
            const srcSampleH = (LOUPE_SIZE / LOUPE_ZOOM) * (vh / rect.height);
            const cx = (mirrorX ? 1 - pt.x : pt.x) * vw;
            const cy = pt.y * vh;
            const sx = cx - srcSampleW / 2;
            const sy = cy - srcSampleH / 2;

            const srcLeft = Math.max(0, sx);
            const srcTop = Math.max(0, sy);
            const srcRight = Math.min(vw, sx + srcSampleW);
            const srcBottom = Math.min(vh, sy + srcSampleH);

            if (srcRight > srcLeft && srcBottom > srcTop) {
              const dstLeft = ((srcLeft - sx) / srcSampleW) * LOUPE_SIZE;
              const dstTop = ((srcTop - sy) / srcSampleH) * LOUPE_SIZE;
              const dstW = ((srcRight - srcLeft) / srcSampleW) * LOUPE_SIZE;
              const dstH = ((srcBottom - srcTop) / srcSampleH) * LOUPE_SIZE;

              ctx.save();
              if (mirrorX) {
                ctx.translate(LOUPE_SIZE, 0);
                ctx.scale(-1, 1);
              }
              ctx.imageSmoothingEnabled = true;
              ctx.drawImage(
                video,
                srcLeft,
                srcTop,
                srcRight - srcLeft,
                srcBottom - srcTop,
                dstLeft,
                dstTop,
                dstW,
                dstH
              );
              ctx.restore();
            }
          }

          // Precision alignment crosshairs
          const mid = LOUPE_SIZE / 2;
          ctx.strokeStyle = 'rgba(2, 6, 23, 0.7)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(0, mid);
          ctx.lineTo(mid - 9, mid);
          ctx.moveTo(mid + 9, mid);
          ctx.lineTo(LOUPE_SIZE, mid);
          ctx.moveTo(mid, 0);
          ctx.lineTo(mid, mid - 9);
          ctx.moveTo(mid, mid + 9);
          ctx.lineTo(mid, LOUPE_SIZE);
          ctx.stroke();

          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(0, mid);
          ctx.lineTo(mid - 9, mid);
          ctx.moveTo(mid + 9, mid);
          ctx.lineTo(LOUPE_SIZE, mid);
          ctx.moveTo(mid, 0);
          ctx.lineTo(mid, mid - 9);
          ctx.moveTo(mid, mid + 9);
          ctx.lineTo(mid, LOUPE_SIZE);
          ctx.stroke();

          // Outer precision reticle ring & center pixel dot
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.9)';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(mid, mid, 11, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#34d399';
          ctx.beginPath();
          ctx.arc(mid, mid, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      rafId = requestAnimationFrame(drawLoupe);
    };

    rafId = requestAnimationFrame(drawLoupe);
    return () => cancelAnimationFrame(rafId);
  }, [draggingIdx, mirrorX]);

  const handleAutoDetectBoard = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      setDetectFeedback({
        kind: 'warn',
        text: 'Camera feed is still initializing — try again in a moment.',
      });
      return;
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(1, DETECT_MAX_DIM / Math.max(vw, vh));
    const cw = Math.max(64, Math.round(vw * scale));
    const ch = Math.max(64, Math.round(vh * scale));

    if (!detectCanvasRef.current) {
      detectCanvasRef.current = document.createElement('canvas');
    }
    const canvas = detectCanvasRef.current;
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.save();
    if (mirrorX) {
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, cw, ch);
    ctx.restore();

    const imageData = ctx.getImageData(0, 0, cw, ch);
    ctx.clearRect(0, 0, cw, ch);

    const detected = autoDetectBoardCorners(imageData);
    if (detected) {
      setCorners(detected);
      setDetectFeedback({
        kind: 'success',
        text: 'Board corners snapped! Drag handles 1–4 with the magnifier to fine-tune.',
      });
    } else {
      setDetectFeedback({
        kind: 'warn',
        text: 'No 8×8 grid detected — center the chessboard in frame or drag corners manually.',
      });
    }
  }, [mirrorX]);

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

  const aspectRatio = videoDims.width / Math.max(1, videoDims.height);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-2.5 backdrop-blur-md sm:p-4">
      <div className="glass-panel flex max-h-[95vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cyan-500/20 text-cyan-300">
              <ScanLine className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                4-Corner Chessboard Calibration
              </h3>
              <p className="text-[11px] text-slate-400 sm:text-xs">
                Tap Auto-Detect Board or drag corners {cornerSquares.join(', ')} with the 2.5×
                magnifier. Your side ({userColor === 'w' ? 'White' : 'Black'}) sits at the bottom.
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

        {/* Live Video Preview + Native Aspect Container + Interactive 4-Corner Quad */}
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto bg-black/95 p-2.5 sm:p-4">
          <div
            ref={containerRef}
            style={{
              aspectRatio: `${videoDims.width} / ${videoDims.height}`,
              width: `min(100%, calc(65vh * ${aspectRatio.toFixed(6)}))`,
              maxHeight: '65vh',
            }}
            className="relative mx-auto touch-none overflow-hidden rounded-xl border border-white/15 bg-slate-900 select-none"
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={syncVideoDims}
              onLoadedData={syncVideoDims}
              onResize={syncVideoDims}
              className={`h-full w-full object-contain ${mirrorX ? '-scale-x-100' : ''}`}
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
            {corners.map((pt, idx) => {
              const isDraggingThis = draggingIdx === idx;
              return (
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
                  title={cornerLabels[idx]}
                  aria-label={`Corner ${idx + 1} (${cornerSquares[idx]})`}
                  className="group absolute -translate-x-1/2 -translate-y-1/2 touch-none p-2 cursor-grab active:cursor-grabbing"
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full border-2 text-[10px] font-bold shadow-lg transition ${
                      isDraggingThis
                        ? 'scale-90 border-emerald-300 bg-cyan-400/35 text-white ring-2 ring-cyan-300/60'
                        : 'border-white bg-cyan-500 text-slate-950 group-hover:scale-110'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className={`pointer-events-none absolute top-9 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-cyan-200 transition ${
                      isDraggingThis ? 'opacity-0' : 'opacity-85 sm:opacity-0 sm:group-hover:opacity-100'
                    }`}
                  >
                    {cornerSquares[idx]}
                  </span>
                </button>
              );
            })}
          </div>

          {detectFeedback && (
            <div
              className={`mt-2.5 rounded-lg border px-3 py-1.5 text-center text-[11px] font-medium ${
                detectFeedback.kind === 'success'
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              {detectFeedback.text}
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleAutoDetectBoard}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 text-xs font-semibold text-cyan-200 shadow-sm transition hover:bg-cyan-500/30"
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
              Auto-Detect Board
            </button>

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
              onClick={() => {
                setCorners(DEFAULT_BOARD_CORNERS);
                setDetectFeedback(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Grid
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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

      {/* 2.5x Precision Finger/Cursor Magnifier Loupe */}
      {draggingIdx !== null && loupePos && (
        <div
          style={{ left: `${loupePos.left}px`, top: `${loupePos.top}px` }}
          className="pointer-events-none fixed z-[60] flex flex-col items-center overflow-hidden rounded-2xl border-2 border-cyan-300/85 bg-slate-950/95 shadow-[0_12px_38px_rgba(0,0,0,0.8)] backdrop-blur-md"
        >
          <div className="flex w-full items-center justify-between border-b border-white/10 bg-slate-900/90 px-2 py-1 text-[10px] font-semibold text-cyan-200">
            <span>
              #{draggingIdx + 1} • {cornerSquares[draggingIdx]}
            </span>
            <span className="rounded bg-emerald-500/20 px-1 py-0.5 font-mono text-[9px] text-emerald-300">
              2.5×
            </span>
          </div>
          <canvas
            ref={loupeCanvasRef}
            style={{ width: `${LOUPE_SIZE}px`, height: `${LOUPE_SIZE}px` }}
            className="block"
          />
        </div>
      )}
    </div>
  );
};
