# O.R.I.O.N. Chess Vision — Real-Time Camera Chess Tactical Analysis

Production-ready full-stack web application for real-time camera-assisted chess analysis with a custom **Boss / User access-control system**, classic **Chess.com tournament aesthetics**, **Stockfish 19 WASM (3500+ Elo)** inside a Web Worker, and **zero-storage live camera board detection**.

---

## Features

- **Atmospheric Static Smoke UI**: Deep obsidian dark glassmorphism layered over high-resolution domain-warped fBm static smoke textures (`public/textures/smoke-base.png`, `public/textures/smoke-wisps.png`) with subtle indigo, emerald, amber, and violet ambient glows.
- **Chess.com Tournament Board**: `#769656` green & `#EEEED2` cream squares, yellow last-move highlights (`#F5F682` / `#B9CA43`), crisp Staunton vector pieces, rank/file coordinates, and SVG directional tactical arrows.
- **Boss & User Access Control (Username + Password Only)**:
  - **No Email / No OAuth**.
  - **Boss Command Mode**: Protected by `BOSS_PASSWORD` (defaults to `ORION_BOSS_2026` unless overridden via `.env` / environment variable). Displays **"Welcome Boss"** banner and Boss Control Dashboard immediately upon login.
  - **Persistent Single Unique ID**: Every user receives **one permanent Unique ID** (`OCV-XXXX-XXXXXX`) stored in SQLite (`node:sqlite`) and reused across every future access request.
  - **Real-Time Approval & "Revoke All" Kill-Switch**: Users stay on a live **"Waiting for Boss Approval"** screen over WebSockets. Clicking **Revoke All** in the Boss Dashboard immediately terminates all active non-Boss sessions, disconnects logged-in users instantly, and resets their status to `revoked`.
- **Zero-Storage Live Camera Vision**:
  - Uses `navigator.mediaDevices.getUserMedia()` strictly for in-memory `<video>` + offscreen `<canvas>` frame processing (no `MediaRecorder`, no file downloads, no server uploads).
  - Quick **4-corner calibration overlay** with live 8×8 perspective grid preview.
  - Corner-docked **Cam On / Off** widget that immediately releases all media tracks (`track.stop()`) when turned off.
- **70% / 30% Split Screen & Strict Sequential Moves**:
  - Board always oriented with **Opponent on top** and **User on bottom** (White or Black selectable at match start).
  - Chronological move tracking with **Undo / Redo / Takebacks disabled**.
  - **30% Tactical Intelligence Sidebar** powered by `chess.js` + **Stockfish 19 WASM** (Skill Level 20, MultiPV 3, Depth 22 target with strict `≤ 10s` cap):
    - Best Move, Eval Bar, MultiPV lines & Strategic Purpose explanation.
    - Opponent Threat & Pin Scanner (Absolute Pins, Relative Pins, Direct Attacks, Forks, Discovered Threats, Incoming Attack Vectors).

---

## Configuration

Copy `.env.example` to `.env` (or export environment variables):

```env
BOSS_PASSWORD=ORION_BOSS_2026
PORT=3001
DB_PATH=./data/chess_access.db
```

> **Default Boss Password**: `ORION_BOSS_2026` (defined in `server/config.ts` as `DEFAULT_BOSS_PASSWORD` and overridden whenever `BOSS_PASSWORD` is set in the environment).

---

## Quick Start

### 1. Install dependencies & prepare Stockfish WASM assets

```bash
npm install
npm run setup:stockfish
```

### 2. Development Mode (API + WebSocket + Vite Hot Reload)

```bash
npm run dev
```

- Frontend Vite dev server: `http://localhost:5173`
- Backend API & WebSocket server: `http://localhost:3001`

### 3. Production Build & Start

```bash
npm run build
npm start
```

Serves both the compiled backend API/WebSocket and static frontend bundle on `http://localhost:3001` (with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers enabled for multi-threaded Stockfish 19 WASM).

---

## Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
