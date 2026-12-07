import React, { useEffect, useRef } from 'react';
import type { Color, PieceSymbol, Square } from 'chess.js';
import type { MoveGradeKind } from '../engine/moveGrading';
import { STAUNTON_VECTORS } from './stauntonPaths';

export interface MoveEffectEvent {
  id: number;
  piece: PieceSymbol;
  color: Color;
  from: Square;
  to: Square;
  grade: MoveGradeKind;
}

interface BoardEffectsLayerProps {
  userColor: Color;
  boardOrientation?: Color;
  moveEffect: MoveEffectEvent | null;
  victoryActive: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  life: number;
  maxLife: number;
  color: string;
  shape: 'ember' | 'diamond' | 'spark';
  rotation: number;
  vRot: number;
}

interface SmokePuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
  curlPhase: number;
  tint: 'emerald' | 'cyan' | 'gold' | 'indigo';
}

interface EnergyTrail {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  age: number;
  duration: number;
  isTopTier: boolean;
  isGreat: boolean;
}

interface AuraWave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  age: number;
  duration: number;
  primaryColor: string;
  secondaryColor: string;
  intensity: number;
}

interface GiantPieceProjection {
  piece: PieceSymbol;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  ux: number;
  uy: number;
  age: number;
  duration: number;
  glideDuration: number;
  smokeEmitTimer: number;
  isGreat: boolean;
  isTopTier: boolean;
}

const PADDING_PX = 100;

function squareToBoardFraction(
  sq: Square,
  userColor: Color
): { fx: number; fy: number } {
  const fileIdx = sq.charCodeAt(0) - 97;
  const rankIdx = Number(sq[1]) - 1;
  const col = userColor === 'w' ? fileIdx : 7 - fileIdx;
  const row = userColor === 'w' ? 7 - rankIdx : rankIdx;
  return {
    fx: (col + 0.5) / 8,
    fy: (row + 0.5) / 8,
  };
}

function buildPiecePath2D(piece: PieceSymbol): Path2D {
  const def = STAUNTON_VECTORS[piece];
  const combined = new Path2D();
  for (const d of def.paths) {
    combined.addPath(new Path2D(d));
  }
  if (def.circles) {
    for (const c of def.circles) {
      combined.moveTo(c.cx + c.r, c.cy);
      combined.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
    }
  }
  return combined;
}

/**
 * Creates a soft multi-lobe procedural smoke sprite once for silky 60fps swirling tendrils.
 */
function createSmokeSprite(
  rgb: string
): HTMLCanvasElement {
  const size = 96;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  const lobes = [
    { x: 48, y: 48, r: 42, a: 0.34 },
    { x: 34, y: 42, r: 28, a: 0.24 },
    { x: 60, y: 40, r: 26, a: 0.22 },
    { x: 44, y: 60, r: 28, a: 0.22 },
    { x: 54, y: 30, r: 22, a: 0.18 },
  ];

  for (const l of lobes) {
    const grad = ctx.createRadialGradient(l.x, l.y, 2, l.x, l.y, l.r);
    grad.addColorStop(0, `rgba(${rgb}, ${l.a})`);
    grad.addColorStop(0.5, `rgba(${rgb}, ${l.a * 0.45})`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
    ctx.fill();
  }
  return off;
}

export const BoardEffectsLayer: React.FC<BoardEffectsLayerProps> = ({
  userColor,
  boardOrientation,
  moveEffect,
  victoryActive,
}) => {
  const effectiveOrientation = boardOrientation ?? userColor;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const smokePuffsRef = useRef<SmokePuff[]>([]);
  const trailsRef = useRef<EnergyTrail[]>([]);
  const wavesRef = useRef<AuraWave[]>([]);
  const projectionRef = useRef<GiantPieceProjection | null>(null);

  const piecePathsRef = useRef<Partial<Record<PieceSymbol, Path2D>>>({});
  const smokeSpritesRef = useRef<Record<SmokePuff['tint'], HTMLCanvasElement> | null>(
    null
  );

  const victoryStartRef = useRef<number | null>(null);
  const victoryBurstTimerRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const sizeRef = useRef<{ width: number; height: number }>({
    width: 640 + PADDING_PX * 2,
    height: 640 + PADDING_PX * 2,
  });

  const victoryActiveRef = useRef(victoryActive);
  useEffect(() => {
    victoryActiveRef.current = victoryActive;
    if (victoryActive) {
      victoryStartRef.current = performance.now();
      victoryBurstTimerRef.current = 0;
    } else {
      victoryStartRef.current = null;
    }
  }, [victoryActive]);

  const ensureLoopRunning = useRef<() => void>(() => {});

  // Resize observer keeps canvas crisp at Retina/HiDPI scale
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const updateSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      sizeRef.current = { width: rect.width, height: rect.height };
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Main 60fps Canvas render loop
  useEffect(() => {
    const getPiecePath = (piece: PieceSymbol): Path2D => {
      const cached = piecePathsRef.current[piece];
      if (cached) return cached;
      const created = buildPiecePath2D(piece);
      piecePathsRef.current[piece] = created;
      return created;
    };

    const getSmokeSprite = (tint: SmokePuff['tint']): HTMLCanvasElement => {
      if (!smokeSpritesRef.current) {
        smokeSpritesRef.current = {
          emerald: createSmokeSprite('16, 185, 129'),
          cyan: createSmokeSprite('34, 211, 238'),
          gold: createSmokeSprite('251, 191, 36'),
          indigo: createSmokeSprite('99, 102, 241'),
        };
      }
      return smokeSpritesRef.current[tint];
    };

    const renderFrame = (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafRef.current = null;
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafRef.current = null;
        return;
      }

      const dt =
        lastFrameTsRef.current > 0
          ? Math.min(0.05, (now - lastFrameTsRef.current) / 1000)
          : 0.016;
      lastFrameTsRef.current = now;

      const dpr = canvas.width / Math.max(1, sizeRef.current.width);
      const W = sizeRef.current.width;
      const H = sizeRef.current.height;
      const boardW = Math.max(60, W - PADDING_PX * 2);
      const boardH = Math.max(60, H - PADDING_PX * 2);
      const cx = W / 2;
      const cy = H / 2;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // 1. Expanding volumetric aura waves (lighter blend)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = wavesRef.current.length - 1; i >= 0; i--) {
        const w = wavesRef.current[i];
        w.age += dt;
        const p = Math.min(1, w.age / w.duration);
        if (p >= 1) {
          wavesRef.current.splice(i, 1);
          continue;
        }
        const eased = 1 - Math.pow(1 - p, 3);
        const r = w.radius + (w.maxRadius - w.radius) * eased;
        const alpha = w.intensity * (1 - p);

        const grad = ctx.createRadialGradient(w.x, w.y, r * 0.14, w.x, w.y, r);
        grad.addColorStop(0, `rgba(${w.primaryColor}, ${alpha * 0.85})`);
        grad.addColorStop(0.5, `rgba(${w.secondaryColor}, ${alpha * 0.55})`);
        grad.addColorStop(1, `rgba(${w.secondaryColor}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(w.x, w.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 2. Full-Board-Sized Moving Staunton Silhouette Projection + Swirling Smoke
      const proj = projectionRef.current;
      if (proj) {
        proj.age += dt;
        const progress = proj.age / proj.duration;
        if (progress >= 1) {
          projectionRef.current = null;
        } else {
          const glideRaw = Math.min(1, proj.age / proj.glideDuration);
          const glide = 1 - Math.pow(1 - glideRaw, 3);
          const px = proj.startX + (proj.targetX - proj.startX) * glide;
          const py = proj.startY + (proj.targetY - proj.startY) * glide;

          // Envelope: quick crisp reveal -> commanding hero hold -> smooth fade
          const fadeIn = Math.min(1, proj.age / 0.18);
          const fadeOut =
            progress > 0.58 ? 1 - Math.pow((progress - 0.58) / 0.42, 1.7) : 1;
          const envelope = Math.max(0, Math.min(1, fadeIn * fadeOut));

          // 100% full-board height & width projection (Staunton vector paths occupy 33/45 of viewBox)
          const heroBreath = 1 + 0.05 * Math.sin(proj.age * 1.8);
          const targetSpan = Math.min(boardW, boardH) * 1.28;
          const scale = ((targetSpan / 45) * (0.88 + 0.12 * glide) * heroBreath);

          // Spawn swirling realistic smoke tendrils wrapping around and rising off the silhouette
          proj.smokeEmitTimer += dt;
          if (proj.age < 1.95 && proj.smokeEmitTimer >= 0.045) {
            proj.smokeEmitTimer = 0;
            const puffsToEmit = proj.isTopTier ? 3 : 2;
            for (let k = 0; k < puffsToEmit; k++) {
              const angle = Math.random() * Math.PI * 2;
              const ringR =
                boardW * (0.28 + Math.random() * 0.27);
              const sx = px + Math.cos(angle) * ringR;
              const sy = py + Math.sin(angle) * ringR * 0.92;
              const tint: SmokePuff['tint'] = proj.isGreat
                ? k % 2 === 0
                  ? 'gold'
                  : 'emerald'
                : proj.isTopTier
                  ? k % 2 === 0
                    ? 'emerald'
                    : 'cyan'
                  : k % 2 === 0
                    ? 'cyan'
                    : 'indigo';

              smokePuffsRef.current.push({
                x: sx,
                y: sy,
                vx: Math.cos(angle) * 26 + proj.ux * 16,
                vy: -24 - Math.random() * 44 + proj.uy * 10,
                radius: 30 + Math.random() * 24,
                maxRadius: 88 + Math.random() * 52,
                alpha: proj.isGreat ? 0.44 : 0.34,
                life: 0,
                maxLife: 1.35 + Math.random() * 0.8,
                rotation: Math.random() * Math.PI * 2,
                vRot: (Math.random() - 0.5) * 1.1,
                curlPhase: Math.random() * Math.PI * 2,
                tint,
              });
            }

            // Extra rising ember sparks on Great / Best moves
            if (proj.isTopTier) {
              const colors = proj.isGreat
                ? ['#fbbf24', '#fde047', '#10b981', '#22d3ee']
                : ['#10b981', '#34d399', '#22d3ee'];
              const a = Math.random() * Math.PI * 2;
              const r = boardW * (0.34 + Math.random() * 0.22);
              particlesRef.current.push({
                x: px + Math.cos(a) * r,
                y: py + Math.sin(a) * r,
                vx: Math.cos(a) * 18,
                vy: -36 - Math.random() * 48,
                size: 2.2 + Math.random() * 2.8,
                alpha: 0.9,
                life: 0,
                maxLife: 1.0 + Math.random() * 0.65,
                color: colors[Math.floor(Math.random() * colors.length)],
                shape: proj.isGreat ? 'spark' : 'ember',
                rotation: Math.random() * Math.PI * 2,
                vRot: (Math.random() - 0.5) * 3.5,
              });
            }
          }

          // Deep radial volumetric aura behind the giant piece
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const auraR = Math.max(boardW, boardH) * (proj.isGreat ? 0.78 : 0.68);
          const auraGrad = ctx.createRadialGradient(
            px,
            py,
            boardW * 0.12,
            px,
            py,
            auraR
          );
          if (proj.isGreat) {
            auraGrad.addColorStop(0, `rgba(251, 191, 36, ${0.42 * envelope})`);
            auraGrad.addColorStop(0.45, `rgba(16, 185, 129, ${0.34 * envelope})`);
            auraGrad.addColorStop(0.75, `rgba(34, 211, 238, ${0.18 * envelope})`);
            auraGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
          } else if (proj.isTopTier) {
            auraGrad.addColorStop(0, `rgba(16, 185, 129, ${0.38 * envelope})`);
            auraGrad.addColorStop(0.55, `rgba(34, 211, 238, ${0.26 * envelope})`);
            auraGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
          } else {
            auraGrad.addColorStop(0, `rgba(16, 185, 129, ${0.26 * envelope})`);
            auraGrad.addColorStop(0.55, `rgba(34, 211, 238, ${0.18 * envelope})`);
            auraGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
          }
          ctx.fillStyle = auraGrad;
          ctx.beginPath();
          ctx.arc(px, py, auraR, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // Render Giant Staunton Vector Silhouette + Multi-Pass Volumetric Rim-Light
          const piecePath = getPiecePath(proj.piece);
          ctx.save();
          ctx.translate(px, py);
          ctx.scale(scale, scale);
          ctx.translate(-22.5, -22.5);

          // Core dark obsidian + translucent energy gradient fill
          ctx.globalAlpha = envelope * 0.9;
          const coreGrad = ctx.createLinearGradient(0, 6, 0, 39);
          if (proj.isGreat) {
            coreGrad.addColorStop(0, 'rgba(251, 191, 36, 0.48)');
            coreGrad.addColorStop(0.45, 'rgba(12, 32, 42, 0.88)');
            coreGrad.addColorStop(1, 'rgba(16, 185, 129, 0.42)');
          } else {
            coreGrad.addColorStop(0, 'rgba(34, 211, 238, 0.36)');
            coreGrad.addColorStop(0.5, 'rgba(10, 22, 38, 0.88)');
            coreGrad.addColorStop(1, 'rgba(16, 185, 129, 0.32)');
          }
          ctx.fillStyle = coreGrad;
          ctx.fill(piecePath);

          // Volumetric rim-light contours extending brightly around board edges
          ctx.globalCompositeOperation = 'lighter';
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          // Outer diffuse halo rim
          ctx.globalAlpha = envelope * (proj.isGreat ? 0.55 : 0.42);
          ctx.strokeStyle = proj.isGreat ? '#f59e0b' : '#10b981';
          ctx.lineWidth = 2.4;
          ctx.stroke(piecePath);

          // Mid electric contour
          ctx.globalAlpha = envelope * (proj.isGreat ? 0.82 : 0.68);
          ctx.strokeStyle = proj.isGreat ? '#fde047' : '#22d3ee';
          ctx.lineWidth = 0.95;
          ctx.stroke(piecePath);

          // Crisp inner white-cyan / gold rim-light highlight
          ctx.globalAlpha = envelope * 0.95;
          ctx.strokeStyle = proj.isGreat ? '#fef9c3' : '#cffafe';
          ctx.lineWidth = 0.34;
          ctx.stroke(piecePath);

          ctx.restore();
        }
      }

      // 3. Render swirling realistic smoke tendrils
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = smokePuffsRef.current.length - 1; i >= 0; i--) {
        const puff = smokePuffsRef.current[i];
        puff.life += dt;
        const p = puff.life / puff.maxLife;
        if (p >= 1) {
          smokePuffsRef.current.splice(i, 1);
          continue;
        }
        const curl = Math.sin(puff.life * 2.4 + puff.curlPhase) * 22;
        puff.x += (puff.vx + curl) * dt;
        puff.y += puff.vy * dt;
        puff.vx *= 0.985;
        puff.rotation += puff.vRot * dt;
        const r = puff.radius + (puff.maxRadius - puff.radius) * Math.sqrt(p);
        const fade = Math.sin(Math.min(1, p) * Math.PI);

        const sprite = getSmokeSprite(puff.tint);
        ctx.save();
        ctx.globalAlpha = puff.alpha * fade;
        ctx.translate(puff.x, puff.y);
        ctx.rotate(puff.rotation);
        ctx.drawImage(sprite, -r, -r, r * 2, r * 2);
        ctx.restore();
      }
      ctx.restore();

      // 4. Victory volumetric light rays + edge celebratory bursts (existing feature preserved)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      if (victoryActiveRef.current) {
        const elapsed =
          victoryStartRef.current !== null ? (now - victoryStartRef.current) / 1000 : 0;
        const fadeIn = Math.min(1, elapsed / 0.65);

        const rayCount = 12;
        const baseAngle = elapsed * 0.22;
        for (let i = 0; i < rayCount; i++) {
          const angle = baseAngle + (i / rayCount) * Math.PI * 2;
          const isGold = i % 2 === 0;
          const rayLen = Math.max(boardW, boardH) * 0.72;
          const spread = 0.12 + 0.03 * Math.sin(elapsed * 1.7 + i);

          const grad = ctx.createRadialGradient(cx, cy, boardW * 0.16, cx, cy, rayLen);
          if (isGold) {
            grad.addColorStop(0, `rgba(251, 191, 36, ${0.22 * fadeIn})`);
            grad.addColorStop(0.55, `rgba(245, 158, 11, ${0.11 * fadeIn})`);
            grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
          } else {
            grad.addColorStop(0, `rgba(16, 185, 129, ${0.22 * fadeIn})`);
            grad.addColorStop(0.55, `rgba(34, 211, 238, ${0.09 * fadeIn})`);
            grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
          }

          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, rayLen, angle - spread, angle + spread);
          ctx.closePath();
          ctx.fill();
        }

        victoryBurstTimerRef.current += dt;
        if (victoryBurstTimerRef.current >= 0.42) {
          victoryBurstTimerRef.current = 0;
          wavesRef.current.push({
            x: cx,
            y: cy,
            radius: boardW * 0.34,
            maxRadius: Math.max(W, H) * 0.62,
            age: 0,
            duration: 1.8,
            primaryColor: '251, 191, 36',
            secondaryColor: '16, 185, 129',
            intensity: 0.36,
          });

          const palette = ['#fbbf24', '#fcd34d', '#10b981', '#34d399', '#22d3ee'];
          for (let k = 0; k < 14; k++) {
            const side = k % 4;
            const t = Math.random();
            let px = PADDING_PX + t * boardW;
            let py = PADDING_PX + t * boardH;
            let vx = (Math.random() - 0.5) * 45;
            let vy = -30 - Math.random() * 65;

            if (side === 0) {
              py = PADDING_PX + (Math.random() - 0.5) * 14;
              vy = -25 - Math.random() * 55;
            } else if (side === 1) {
              py = PADDING_PX + boardH + (Math.random() - 0.5) * 14;
              vy = 20 + Math.random() * 45;
            } else if (side === 2) {
              px = PADDING_PX + (Math.random() - 0.5) * 14;
              vx = -25 - Math.random() * 50;
            } else {
              px = PADDING_PX + boardW + (Math.random() - 0.5) * 14;
              vx = 25 + Math.random() * 50;
            }

            particlesRef.current.push({
              x: px,
              y: py,
              vx,
              vy,
              size: 2.4 + Math.random() * 3.8,
              alpha: 0.95,
              life: 0,
              maxLife: 1.4 + Math.random() * 1.1,
              color: palette[Math.floor(Math.random() * palette.length)],
              shape: k % 3 === 0 ? 'diamond' : k % 2 === 0 ? 'spark' : 'ember',
              rotation: Math.random() * Math.PI * 2,
              vRot: (Math.random() - 0.5) * 3.2,
            });
          }
        }
      }

      // 5. Render luminous move energy trails
      for (let i = trailsRef.current.length - 1; i >= 0; i--) {
        const tr = trailsRef.current[i];
        tr.age += dt;
        const p = Math.min(1, tr.age / tr.duration);
        if (p >= 1) {
          trailsRef.current.splice(i, 1);
          continue;
        }
        const fade = Math.sin(p * Math.PI);
        const grad = ctx.createLinearGradient(tr.x1, tr.y1, tr.x2, tr.y2);
        if (tr.isGreat) {
          grad.addColorStop(0, `rgba(251, 191, 36, ${0.15 * fade})`);
          grad.addColorStop(0.5, `rgba(16, 185, 129, ${0.75 * fade})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${0.95 * fade})`);
        } else if (tr.isTopTier) {
          grad.addColorStop(0, `rgba(16, 185, 129, ${0.18 * fade})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${0.85 * fade})`);
        } else {
          grad.addColorStop(0, `rgba(56, 189, 248, ${0.12 * fade})`);
          grad.addColorStop(1, `rgba(16, 185, 129, ${0.58 * fade})`);
        }

        ctx.strokeStyle = grad;
        ctx.lineWidth = tr.isGreat ? 22 : tr.isTopTier ? 16 : 11;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tr.x1, tr.y1);
        ctx.lineTo(tr.x2, tr.y2);
        ctx.stroke();
      }

      // 6. Render luminous sparks & embers
      for (let i = particlesRef.current.length - 1; i >= 0; i--) {
        const pt = particlesRef.current[i];
        pt.life += dt;
        const progress = pt.life / pt.maxLife;
        if (progress >= 1) {
          particlesRef.current.splice(i, 1);
          continue;
        }
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vx *= 0.985;
        pt.vy *= 0.985;
        pt.rotation += pt.vRot * dt;

        const alpha = pt.alpha * (1 - progress * progress);
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rotation);
        ctx.fillStyle = pt.color;

        if (pt.shape === 'diamond') {
          const s = pt.size * 1.45;
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.62, 0);
          ctx.lineTo(0, s);
          ctx.lineTo(-s * 0.62, 0);
          ctx.closePath();
          ctx.fill();
        } else if (pt.shape === 'spark') {
          const s = pt.size * 1.75;
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.22, -s * 0.22);
          ctx.lineTo(s, 0);
          ctx.lineTo(s * 0.22, s * 0.22);
          ctx.lineTo(0, s);
          ctx.lineTo(-s * 0.22, s * 0.22);
          ctx.lineTo(-s, 0);
          ctx.lineTo(-s * 0.22, -s * 0.22);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();

      ctx.restore();

      const hasWork =
        victoryActiveRef.current ||
        projectionRef.current !== null ||
        smokePuffsRef.current.length > 0 ||
        particlesRef.current.length > 0 ||
        trailsRef.current.length > 0 ||
        wavesRef.current.length > 0;

      if (hasWork) {
        rafRef.current = requestAnimationFrame(renderFrame);
      } else {
        rafRef.current = null;
        lastFrameTsRef.current = 0;
      }
    };

    ensureLoopRunning.current = () => {
      if (rafRef.current === null) {
        lastFrameTsRef.current = 0;
        rafRef.current = requestAnimationFrame(renderFrame);
      }
    };

    if (victoryActive) {
      ensureLoopRunning.current();
    }

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [victoryActive]);

  // Spawn giant full-board Staunton piece projection, smoke tendrils, aura waves & sparks
  useEffect(() => {
    if (!moveEffect) return;
    const { width, height } = sizeRef.current;
    const boardW = Math.max(60, width - PADDING_PX * 2);
    const boardH = Math.max(60, height - PADDING_PX * 2);
    const cx = width / 2;
    const cy = height / 2;

    const a = squareToBoardFraction(moveEffect.from, effectiveOrientation);
    const b = squareToBoardFraction(moveEffect.to, effectiveOrientation);
    const x1 = PADDING_PX + a.fx * boardW;
    const y1 = PADDING_PX + a.fy * boardH;
    const x2 = PADDING_PX + b.fx * boardW;
    const y2 = PADDING_PX + b.fy * boardH;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;

    const isGreat = moveEffect.grade === 'great';
    const isBest = moveEffect.grade === 'best';
    const isTopTier = isGreat || isBest;

    // Giant full-board Staunton silhouette gliding along user move trajectory into commanding center
    const glideOffset = Math.min(130, Math.max(60, len * 0.4));
    projectionRef.current = {
      piece: moveEffect.piece,
      startX: cx - ux * glideOffset,
      startY: cy - uy * glideOffset,
      targetX: cx,
      targetY: cy,
      ux,
      uy,
      age: 0,
      duration: isGreat ? 3.8 : isBest ? 3.4 : 2.9,
      glideDuration: 0.62,
      smokeEmitTimer: 0.04,
      isGreat,
      isTopTier,
    };

    // Initial smoke burst around the piece path
    const initialSmokeCount = isTopTier ? 16 : 10;
    for (let i = 0; i < initialSmokeCount; i++) {
      const angle = (i / initialSmokeCount) * Math.PI * 2;
      const r = boardW * (0.3 + Math.random() * 0.22);
      smokePuffsRef.current.push({
        x: cx + Math.cos(angle) * r,
        y: cy + Math.sin(angle) * r,
        vx: Math.cos(angle) * 34 + ux * 18,
        vy: -22 - Math.random() * 38 + uy * 12,
        radius: 36 + Math.random() * 24,
        maxRadius: 96 + Math.random() * 48,
        alpha: isGreat ? 0.48 : 0.36,
        life: 0,
        maxLife: 1.5 + Math.random() * 0.7,
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 1.2,
        curlPhase: Math.random() * Math.PI * 2,
        tint: isGreat
          ? i % 2 === 0
            ? 'gold'
            : 'emerald'
          : i % 2 === 0
            ? 'cyan'
            : 'emerald',
      });
    }

    trailsRef.current.push({
      x1,
      y1,
      x2,
      y2,
      age: 0,
      duration: isGreat ? 1.2 : 0.9,
      isTopTier,
      isGreat,
    });

    wavesRef.current.push({
      x: cx,
      y: cy,
      radius: boardW * 0.22,
      maxRadius: Math.max(width, height) * (isGreat ? 0.62 : 0.52),
      age: 0,
      duration: isGreat ? 1.55 : isBest ? 1.25 : 0.95,
      primaryColor: isGreat ? '251, 191, 36' : '16, 185, 129',
      secondaryColor: isGreat ? '16, 185, 129' : '34, 211, 238',
      intensity: isGreat ? 0.52 : isBest ? 0.4 : 0.28,
    });

    const sparkCount = isGreat ? 26 : isBest ? 16 : 9;
    const colors = isGreat
      ? ['#fbbf24', '#fde047', '#10b981', '#22d3ee']
      : isBest
        ? ['#10b981', '#34d399', '#22d3ee']
        : ['#38bdf8', '#34d399'];

    for (let i = 0; i < sparkCount; i++) {
      const along = Math.random();
      const px = x1 + (x2 - x1) * (0.2 + 0.8 * along);
      const py = y1 + (y2 - y1) * (0.2 + 0.8 * along);
      const angle = Math.random() * Math.PI * 2;
      const speed = (isGreat ? 55 : 35) + Math.random() * 85;
      particlesRef.current.push({
        x: px,
        y: py,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: isGreat ? 2.5 + Math.random() * 3.5 : 1.8 + Math.random() * 2.5,
        alpha: isTopTier ? 0.92 : 0.65,
        life: 0,
        maxLife: 0.8 + Math.random() * 0.7,
        color: colors[i % colors.length],
        shape: isGreat && i % 2 === 0 ? 'spark' : i % 3 === 0 ? 'diamond' : 'ember',
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 4,
      });
    }

    ensureLoopRunning.current();
  }, [effectiveOrientation, moveEffect]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute -inset-[100px] z-0 h-[calc(100%+200px)] w-[calc(100%+200px)]"
    />
  );
};
