import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Crosshair,
  Minimize2,
  Maximize2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import {
  computeBoardToSourceHomography,
  DEFAULT_BOARD_CORNERS,
  extractBoardSignatures,
  TemporalMoveDetector,
  WARPED_BOARD_SIZE,
  warpFrameToBoardGray,
  type BoardCorners,
  type DetectionStatus,
} from '../vision/boardVision';
import { CameraCalibrationModal } from './CameraCalibrationModal';

interface CameraHudWidgetProps {
  fen: string;
  userColor: Color;
  isCameraActive: boolean;
  onCameraActiveChange: (active: boolean) => void;
  onDetectedMove: (from: Square, to: Square, promotion?: PieceSymbol) => boolean;
  /** External trigger counter so top-bar "Enable Camera" button opens camera seamlessly */
  enableSignal: number;
}

const MAX_CAPTURE_DIM = 640;
const CALIBRATION_STORAGE_KEY = 'orion_chess_cam_calibration_v1';

function loadSavedCalibration(): { corners: BoardCorners; mirrorX: boolean } {
  try {
    const raw = sessionStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return { corners: DEFAULT_BOARD_CORNERS, mirrorX: false };
    const parsed = JSON.parse(raw) as { corners?: BoardCorners; mirrorX?: boolean };
    if (Array.isArray(parsed.corners) && parsed.corners.length === 4) {
      return {
        corners: parsed.corners,
        mirrorX: Boolean(parsed.mirrorX),
      };
    }
  } catch {
    // ignore storage errors
  }
  return { corners: DEFAULT_BOARD_CORNERS, mirrorX: false };
}

export const CameraHudWidget: React.FC<CameraHudWidgetProps> = ({
  fen,
  userColor,
  isCameraActive,
  onCameraActiveChange,
  onDetectedMove,
  enableSignal,
}) => {
  const savedCal = useRef(loadSavedCalibration());
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [corners, setCorners] = useState<BoardCorners>(savedCal.current.corners);
  const [mirrorX, setMirrorX] = useState(savedCal.current.mirrorX);
  const [detectMode, setDetectMode] = useState<'opponent' | 'both'>('both');
  const [status, setStatus] = useState<DetectionStatus>({ kind: 'idle' });
  const [lastDetectedSan, setLastDetectedSan] = useState<string | null>(null);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number }>({
    width: 16,
    height: 9,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Require 4 consecutive low-motion settled frames before committing any single legal move
  const detectorRef = useRef(new TemporalMoveDetector(4, 1));
  const streamRef = useRef<MediaStream | null>(null);
  const baselineFenRef = useRef<string>(fen);

  // Refs prevent polling loop teardown/jitter across board moves
  const fenRef = useRef(fen);
  const userColorRef = useRef(userColor);
  const cornersRef = useRef(corners);
  const mirrorXRef = useRef(mirrorX);
  const detectModeRef = useRef(detectMode);
  const onDetectedMoveRef = useRef(onDetectedMove);

  useEffect(() => {
    fenRef.current = fen;
  }, [fen]);
  useEffect(() => {
    userColorRef.current = userColor;
  }, [userColor]);
  useEffect(() => {
    cornersRef.current = corners;
  }, [corners]);
  useEffect(() => {
    mirrorXRef.current = mirrorX;
  }, [mirrorX]);
  useEffect(() => {
    detectModeRef.current = detectMode;
  }, [detectMode]);
  useEffect(() => {
    onDetectedMoveRef.current = onDetectedMove;
  }, [onDetectedMove]);

  const syncVideoDims = useCallback(() => {
    const el = videoRef.current;
    if (!el || el.videoWidth <= 0 || el.videoHeight <= 0) return;
    setVideoDims((prev) =>
      prev.width === el.videoWidth && prev.height === el.videoHeight
        ? prev
        : { width: el.videoWidth, height: el.videoHeight }
    );
  }, []);

  const stopCameraHardware = useCallback(() => {
    const activeStream = streamRef.current;
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (offscreenCanvasRef.current) {
      const ctx = offscreenCanvasRef.current.getContext('2d');
      ctx?.clearRect(
        0,
        0,
        offscreenCanvasRef.current.width,
        offscreenCanvasRef.current.height
      );
    }
    detectorRef.current = new TemporalMoveDetector(4, 1);
    setStream(null);
    setIsCalibrating(false);
    setStatus({ kind: 'idle' });
    onCameraActiveChange(false);
  }, [onCameraActiveChange]);

  const startCameraHardware = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera API unavailable in this browser context.');
      return;
    }

    try {
      let mediaStream: MediaStream;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'environment',
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      const trackSettings = mediaStream.getVideoTracks()[0]?.getSettings();
      if (
        trackSettings?.width &&
        trackSettings?.height &&
        trackSettings.width > 0 &&
        trackSettings.height > 0
      ) {
        setVideoDims({ width: trackSettings.width, height: trackSettings.height });
      }

      streamRef.current = mediaStream;
      setStream(mediaStream);
      onCameraActiveChange(true);
      setIsCalibrating(true);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Camera permission denied or device unavailable.';
      setCameraError(message);
      stopCameraHardware();
    }
  }, [onCameraActiveChange, stopCameraHardware]);

  // Cleanup camera hardware strictly on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };
  }, []);

  // Respond to external "Enable Camera" button clicks
  const prevSignalRef = useRef(enableSignal);
  useEffect(() => {
    if (enableSignal > prevSignalRef.current) {
      prevSignalRef.current = enableSignal;
      if (!isCameraActive) {
        void startCameraHardware();
      } else {
        setIsCalibrating(true);
      }
    }
  }, [enableSignal, isCameraActive, startCameraHardware]);

  // Attach live stream to preview <video>
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [stream, isMinimized]);

  const captureCurrentSignatures = useCallback(
    (activeCorners: BoardCorners, activeMirror: boolean) => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) return null;

      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 360;
      const scale = Math.min(1, MAX_CAPTURE_DIM / Math.max(vw, vh));
      const captureW = Math.max(64, Math.round(vw * scale));
      const captureH = Math.max(64, Math.round(vh * scale));

      if (!offscreenCanvasRef.current) {
        offscreenCanvasRef.current = document.createElement('canvas');
      }
      const canvas = offscreenCanvasRef.current;
      if (canvas.width !== captureW || canvas.height !== captureH) {
        canvas.width = captureW;
        canvas.height = captureH;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;

      ctx.drawImage(video, 0, 0, captureW, captureH);
      const imageData = ctx.getImageData(0, 0, captureW, captureH);

      const H = computeBoardToSourceHomography(
        activeCorners,
        captureW,
        captureH,
        WARPED_BOARD_SIZE,
        activeMirror
      );
      if (!H) return null;

      const warpedGray = warpFrameToBoardGray(
        imageData.data,
        captureW,
        captureH,
        H,
        activeMirror,
        WARPED_BOARD_SIZE
      );
      return extractBoardSignatures(warpedGray, userColorRef.current, WARPED_BOARD_SIZE);
    },
    []
  );

  const lockBaselineFrame = useCallback(
    (activeCorners: BoardCorners, activeMirror: boolean) => {
      const sigs = captureCurrentSignatures(activeCorners, activeMirror);
      if (sigs) {
        detectorRef.current.setBaseline(sigs);
        baselineFenRef.current = fenRef.current;
        setStatus({ kind: 'tracking', confidence: 0, changedCount: 0 });
      }
    },
    [captureCurrentSignatures]
  );

  const handleManualRelock = () => {
    lockBaselineFrame(cornersRef.current, mirrorXRef.current);
  };

  // Continuous stable in-memory polling loop (~6 fps) without tearing down across moves
  useEffect(() => {
    if (!isCameraActive || !stream || isCalibrating) return;

    const interval = setInterval(() => {
      const activeCorners = cornersRef.current;
      const activeMirror = mirrorXRef.current;
      const currentFen = fenRef.current;
      const currentColor = userColorRef.current;

      if (!detectorRef.current.hasBaseline()) {
        lockBaselineFrame(activeCorners, activeMirror);
        return;
      }

      const chess = new Chess(currentFen);
      if (chess.isGameOver()) return;

      const turn = chess.turn();
      const isOpponentTurn = turn !== currentColor;

      const sigs = captureCurrentSignatures(activeCorners, activeMirror);
      if (!sigs) return;

      // Handle manual digital moves made ahead of physical board sync cleanly
      if (baselineFenRef.current !== currentFen) {
        const baseChess = new Chess(baselineFenRef.current);
        const baseLegal = baseChess.moves({ verbose: true });
        const syncResult = detectorRef.current.processSignatures(sigs, baseLegal);
        setStatus(syncResult);
        if (syncResult.kind === 'detected') {
          baselineFenRef.current = currentFen;
        }
        return;
      }

      if (detectModeRef.current === 'opponent' && !isOpponentTurn) {
        setStatus({ kind: 'idle' });
        return;
      }

      const legalMoves: Move[] = chess.moves({ verbose: true });
      const result = detectorRef.current.processSignatures(sigs, legalMoves);
      setStatus(result);

      if (result.kind === 'detected') {
        const applied = onDetectedMoveRef.current(
          result.move.from,
          result.move.to,
          result.move.promotion
        );
        if (applied) {
          const nextChess = new Chess(currentFen);
          nextChess.move(result.move);
          baselineFenRef.current = nextChess.fen();
          setLastDetectedSan(result.move.san);
        }
      }
    }, 160);

    return () => clearInterval(interval);
  }, [
    captureCurrentSignatures,
    isCalibrating,
    isCameraActive,
    lockBaselineFrame,
    stream,
  ]);

  const chessTurn = new Chess(fen).turn();
  const waitingForOpponent = chessTurn !== userColor;

  let statusLine = waitingForOpponent
    ? 'Watching for opponent move…'
    : 'Watching for your move (Both)…';
  if (status.kind === 'occluded') {
    statusLine = 'Hand / cursor obstruction — paused…';
  } else if (status.kind === 'settling') {
    statusLine = `Stabilizing frame (${status.settledFrames}/${status.requiredSettled})…`;
  } else if (status.kind === 'tracking' && status.topMove) {
    statusLine = `Verifying ${status.topMove}…`;
  } else if (detectMode === 'opponent' && !waitingForOpponent) {
    statusLine = 'Your turn (move manually or toggle Both)';
  }

  const aspectRatio = videoDims.width / Math.max(1, videoDims.height);

  return (
    <>
      <div className="relative z-20 w-full lg:fixed lg:right-4 lg:bottom-4 lg:z-40 lg:w-auto">
        {!isCameraActive ? (
          <div className="glass-panel flex w-full flex-col gap-2 rounded-2xl p-3 lg:w-auto lg:items-end">
            <div className="flex w-full items-center justify-between gap-2.5 lg:w-auto lg:justify-end">
              <div className="flex items-center gap-1.5 text-xs text-slate-300">
                <CameraOff className="h-3.5 w-3.5 text-slate-400" />
                <span>Live Vision • Cam Off</span>
              </div>
              <button
                type="button"
                onClick={() => void startCameraHardware()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-lg transition hover:brightness-110"
              >
                <Camera className="h-3.5 w-3.5" />
                Cam On
              </button>
            </div>
            {cameraError && (
              <p className="text-[11px] text-rose-300 lg:max-w-[230px]">{cameraError}</p>
            )}
          </div>
        ) : (
          <div className="glass-panel w-full overflow-hidden rounded-2xl border border-cyan-400/30 shadow-2xl lg:w-64">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span className="text-[11px] font-semibold text-white">
                  Live Vision
                </span>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300">
                  RAM ONLY
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setIsMinimized((v) => !v)}
                  className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
                  title={isMinimized ? 'Expand preview' : 'Minimize preview'}
                >
                  {isMinimized ? (
                    <Maximize2 className="h-3 w-3" />
                  ) : (
                    <Minimize2 className="h-3 w-3" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={stopCameraHardware}
                  className="rounded-lg bg-rose-500/20 px-2 py-0.5 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/35"
                >
                  Cam Off
                </button>
              </div>
            </div>

            {/* Live Video Feed (Natural Aspect Ratio, up to 65vh on mobile) */}
            <div className={isMinimized ? 'h-0 overflow-hidden' : 'flex justify-center bg-black/95'}>
              <div
                style={{
                  aspectRatio: `${videoDims.width} / ${videoDims.height}`,
                  width: `min(100%, calc(var(--hud-preview-max-h) * ${aspectRatio.toFixed(6)}))`,
                  maxHeight: 'var(--hud-preview-max-h)',
                }}
                className="relative overflow-hidden bg-slate-900 [--hud-preview-max-h:65vh] lg:[--hud-preview-max-h:42vh]"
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
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <polygon
                    points={corners.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                    fill="none"
                    stroke="rgba(34, 211, 238, 0.75)"
                    strokeWidth="0.9"
                  />
                </svg>
                <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-slate-200">
                  <ShieldCheck className="h-3 w-3 text-emerald-400" />
                  No Storage
                </div>
              </div>
            </div>

            {/* Telemetry & Quick Actions */}
            <div className="space-y-2 p-2.5 text-[11px]">
              <div className="flex items-center justify-between text-slate-300">
                <span>{statusLine}</span>
              </div>

              {lastDetectedSan && (
                <div className="rounded bg-emerald-500/15 px-2 py-1 text-[10px] text-emerald-200">
                  Last detected: <span className="font-mono font-bold">{lastDetectedSan}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsCalibrating(true)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/10"
                >
                  <Crosshair className="h-3 w-3 text-cyan-300" />
                  Calibrate
                </button>
                <button
                  type="button"
                  onClick={handleManualRelock}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/10"
                  title="Snap camera baseline to current board position"
                >
                  <RefreshCw className="h-3 w-3 text-emerald-300" />
                  Sync Board
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  setDetectMode((m) => (m === 'both' ? 'opponent' : 'both'))
                }
                title="Both automatically tracks both your external moves and opponent moves; Opponent Only waits for your manual input on your turn."
                className="w-full rounded-lg border border-white/10 bg-slate-900/70 px-2 py-1 text-[10px] text-slate-300 transition hover:border-cyan-400/35"
              >
                Auto-Detect:{' '}
                <span className="font-semibold text-cyan-300">
                  {detectMode === 'both' ? 'Both' : 'Opponent Only'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 4-Corner Board Calibration Overlay */}
      <CameraCalibrationModal
        isOpen={isCalibrating}
        stream={stream}
        userColor={userColor}
        initialCorners={corners}
        initialMirrorX={mirrorX}
        onCancel={() => setIsCalibrating(false)}
        onConfirm={(newCorners, newMirror) => {
          setCorners(newCorners);
          setMirrorX(newMirror);
          cornersRef.current = newCorners;
          mirrorXRef.current = newMirror;
          try {
            sessionStorage.setItem(
              CALIBRATION_STORAGE_KEY,
              JSON.stringify({ corners: newCorners, mirrorX: newMirror })
            );
          } catch {
            // ignore storage errors
          }
          setIsCalibrating(false);
          setTimeout(() => {
            lockBaselineFrame(newCorners, newMirror);
          }, 90);
        }}
      />
    </>
  );
};
