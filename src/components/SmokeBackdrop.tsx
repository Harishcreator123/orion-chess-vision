import React from 'react';

export type SmokeReactiveTone = 'idle' | 'move' | 'great' | 'victory';

interface SmokeBackdropProps {
  reactiveTone?: SmokeReactiveTone;
}

/**
 * Static, multi-layered realistic atmospheric smoke backdrop combining
 * pre-rendered domain-warped fBm smoke PNG textures, subtle multi-tone
 * radial ambient lighting (indigo, emerald, amber, violet), and an SVG
 * micro-fractal veil — with subtle reactive illumination behind the board.
 */
export const SmokeBackdrop: React.FC<SmokeBackdropProps> = ({
  reactiveTone = 'idle',
}) => {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[#050810]"
    >
      {/* Layer 1: High-resolution realistic domain-warped smoke texture */}
      <img
        src="/textures/smoke-base.png"
        alt=""
        className="absolute inset-0 h-full w-full object-cover opacity-95 select-none"
        draggable={false}
      />

      {/* Layer 2: Multi-tone static ambient color scattering */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: [
            'radial-gradient(60% 55% at 14% 18%, rgba(67, 56, 202, 0.24) 0%, transparent 72%)',
            'radial-gradient(55% 50% at 86% 16%, rgba(124, 58, 237, 0.22) 0%, transparent 70%)',
            'radial-gradient(58% 54% at 80% 82%, rgba(16, 185, 129, 0.18) 0%, transparent 72%)',
            'radial-gradient(48% 44% at 15% 86%, rgba(217, 119, 6, 0.18) 0%, transparent 70%)',
          ].join(', '),
        }}
      />

      {/* Layer 3: Reactive subtle smoke illumination behind primary 70% board stage */}
      <div
        className="absolute inset-0 transition-opacity duration-700"
        style={{
          opacity:
            reactiveTone === 'victory'
              ? 0.92
              : reactiveTone === 'great'
                ? 0.78
                : reactiveTone === 'move'
                  ? 0.45
                  : 0,
          backgroundImage:
            reactiveTone === 'victory'
              ? 'radial-gradient(46% 52% at 38% 52%, rgba(251, 191, 36, 0.24) 0%, rgba(16, 185, 129, 0.18) 45%, transparent 78%)'
              : reactiveTone === 'great'
                ? 'radial-gradient(42% 48% at 38% 52%, rgba(245, 158, 11, 0.20) 0%, rgba(16, 185, 129, 0.22) 44%, transparent 75%)'
                : 'radial-gradient(38% 42% at 38% 52%, rgba(34, 211, 238, 0.14) 0%, rgba(16, 185, 129, 0.12) 44%, transparent 72%)',
        }}
      />

      {/* Layer 4: Delicate curling wispy tendrils overlay */}
      <img
        src="/textures/smoke-wisps.png"
        alt=""
        className="absolute inset-0 h-full w-full object-cover opacity-35 mix-blend-screen select-none"
        draggable={false}
      />

      {/* Layer 5: Static SVG fractal turbulence subtle depth filter */}
      <svg className="absolute inset-0 h-full w-full opacity-[0.12] mix-blend-soft-light">
        <defs>
          <filter id="orion-static-smoke-filter" x="0%" y="0%" width="100%" height="100%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.012 0.018"
              numOctaves={4}
              seed={17}
              result="noise"
            />
            <feColorMatrix
              type="matrix"
              values="
                1 0 0 0 0
                0 1 0 0 0
                0 0 1 0 0
                0 0 0 0.7 -0.15"
              in="noise"
            />
          </filter>
        </defs>
        <rect width="100%" height="100%" filter="url(#orion-static-smoke-filter)" />
      </svg>

      {/* Layer 6: Controlled dark readability vignette */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 46% 50%, rgba(5, 8, 16, 0.10) 0%, rgba(4, 7, 14, 0.56) 100%)',
        }}
      />
    </div>
  );
};
