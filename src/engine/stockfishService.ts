import { Chess, type Color, type Square } from 'chess.js';
import {
  buildFlippedTurnFen,
  explainBestMovePurpose,
} from './tacticalAnalyzer';
import {
  parseBestMoveLine,
  parseUciInfoLine,
  type UciPvLine,
} from './uciParser';

export interface EngineAnalysisResult {
  fen: string;
  userColor: Color;
  turn: Color;
  depth: number;
  elapsedMs: number;
  isSearching: boolean;
  multiThreaded: boolean;
  evalCpForUser: number | null;
  mateInForUser: number | null;
  bestMove: {
    uci: string;
    san: string;
    from: Square;
    to: Square;
    purposes: string[];
  } | null;
  opponentThreatMove: {
    uci: string;
    san: string;
    from: Square;
    to: Square;
  } | null;
  pvLines: Array<{
    multipv: number;
    depth: number;
    evalCpForUser: number | null;
    mateInForUser: number | null;
    sanLine: string[];
    uciLine: string[];
  }>;
}

function uciLineToSan(fen: string, uciMoves: string[], maxMoves = 6): string[] {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of uciMoves.slice(0, maxMoves)) {
    if (uci.length < 4) break;
    try {
      const m = chess.move({
        from: uci.slice(0, 2) as Square,
        to: uci.slice(2, 4) as Square,
        promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
      });
      sans.push(m.san);
    } catch {
      break;
    }
  }
  return sans;
}

function uciToMoveDetail(
  fen: string,
  uci: string
): { uci: string; san: string; from: Square; to: Square } | null {
  if (!uci || uci.length < 4) return null;
  const chess = new Chess(fen);
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  try {
    const m = chess.move({
      from,
      to,
      promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
    });
    return { uci, san: m.san, from, to };
  } catch {
    return null;
  }
}

type SearchPhase = 'idle' | 'stopping' | 'main' | 'threat';

export class StockfishWorkerClient {
  private worker: Worker | null = null;
  private ready = false;
  private multiThreaded = false;
  private initPromise: Promise<void> | null = null;

  private activeRunId = 0;
  private phase: SearchPhase = 'idle';
  private activeFen = '';
  private activeUserColor: Color = 'w';
  private activeStartTs = 0;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private pvMap = new Map<number, UciPvLine>();
  private latestBestMoveUci: string | null = null;
  private latestThreatMove: EngineAnalysisResult['opponentThreatMove'] = null;
  private onUpdateCb: ((result: EngineAnalysisResult) => void) | null = null;

  private pendingThreatProbe: {
    runId: number;
    flippedFen: string;
  } | null = null;

  private pendingStart: {
    fen: string;
    userColor: Color;
    onUpdate: (result: EngineAnalysisResult) => void;
  } | null = null;

  async init(): Promise<void> {
    if (this.ready && this.worker) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.spawnWorker();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async spawnWorker(): Promise<void> {
    const canUseMultiThread =
      typeof window !== 'undefined' &&
      Boolean(window.crossOriginIsolated) &&
      typeof SharedArrayBuffer !== 'undefined';

    const scriptUrl = canUseMultiThread
      ? '/stockfish/stockfish-19-lite.js'
      : '/stockfish/stockfish-19-lite-single.js';

    try {
      await this.bootScript(scriptUrl, canUseMultiThread);
    } catch {
      if (canUseMultiThread) {
        await this.bootScript('/stockfish/stockfish-19-lite-single.js', false);
      } else {
        throw new Error('Failed to initialize Stockfish WASM worker.');
      }
    }
  }

  private bootScript(url: string, multiThreaded: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.worker) {
        this.worker.terminate();
        this.worker = null;
      }

      const worker = new Worker(url);
      this.worker = worker;
      this.multiThreaded = multiThreaded;
      let sawUciOk = false;

      const bootTimeout = setTimeout(() => {
        worker.terminate();
        reject(new Error(`Stockfish worker timed out booting ${url}`));
      }, 12_000);

      worker.onerror = (err) => {
        clearTimeout(bootTimeout);
        reject(err instanceof Error ? err : new Error('Worker boot error'));
      };

      worker.onmessage = (ev) => {
        const line = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');

        if (!sawUciOk) {
          if (line === 'uciok') {
            sawUciOk = true;
            const threads = multiThreaded
              ? Math.min(4, Math.max(2, navigator.hardwareConcurrency || 2))
              : 1;
            if (multiThreaded) {
              worker.postMessage(`setoption name Threads value ${threads}`);
            }
            worker.postMessage('setoption name Hash value 64');
            worker.postMessage('setoption name Skill Level value 20');
            worker.postMessage('setoption name UCI_LimitStrength value false');
            worker.postMessage('setoption name MultiPV value 3');
            worker.postMessage('isready');
          }
          return;
        }

        if (!this.ready) {
          if (line === 'readyok') {
            clearTimeout(bootTimeout);
            this.ready = true;
            // Attach steady-state message handler
            worker.onmessage = (msgEv) => {
              const msg =
                typeof msgEv.data === 'string' ? msgEv.data : String(msgEv.data ?? '');
              this.handleEngineMessage(msg);
            };
            resolve();
          }
          return;
        }
      };

      worker.postMessage('uci');
    });
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  async analyzePosition(
    fen: string,
    userColor: Color,
    onUpdate: (result: EngineAnalysisResult) => void
  ): Promise<void> {
    const chess = new Chess(fen);
    if (chess.isGameOver()) {
      this.activeRunId++;
      this.phase = 'idle';
      this.clearWatchdog();
      onUpdate({
        fen,
        userColor,
        turn: chess.turn(),
        depth: 0,
        elapsedMs: 0,
        isSearching: false,
        multiThreaded: this.multiThreaded,
        evalCpForUser: chess.isCheckmate()
          ? chess.turn() === userColor
            ? -30000
            : 30000
          : 0,
        mateInForUser: chess.isCheckmate() ? 0 : null,
        bestMove: null,
        opponentThreatMove: null,
        pvLines: [],
      });
      return;
    }

    await this.init();

    // If a search is currently active, stop cleanly and wait for readyok before launching next search
    if (this.phase !== 'idle' && this.worker) {
      const wasStopping = this.phase === 'stopping';
      this.pendingStart = { fen, userColor, onUpdate };
      this.activeRunId++;
      this.clearWatchdog();
      if (!wasStopping) {
        this.phase = 'stopping';
        this.worker.postMessage('stop');
        this.worker.postMessage('isready');
      }
      return;
    }

    this.startMainSearch(fen, userColor, onUpdate);
  }

  private startMainSearch(
    fen: string,
    userColor: Color,
    onUpdate: (result: EngineAnalysisResult) => void
  ): void {
    if (!this.worker) return;
    this.activeRunId++;
    const runId = this.activeRunId;
    this.phase = 'main';
    this.activeFen = fen;
    this.activeUserColor = userColor;
    this.activeStartTs = performance.now();
    this.pvMap.clear();
    this.latestBestMoveUci = null;
    this.latestThreatMove = null;
    this.pendingThreatProbe = null;
    this.onUpdateCb = onUpdate;

    const isUserTurn = new Chess(fen).turn() === userColor;

    // Emit immediate searching status
    onUpdate(this.buildSnapshot(true));

    this.worker.postMessage(`setoption name MultiPV value ${isUserTurn ? 3 : 1}`);
    this.worker.postMessage(`position fen ${fen}`);
    if (isUserTurn) {
      // Full 3500+ Elo search for User's turn: Depth 22 target with strict 8000ms cap (< 10s total)
      this.worker.postMessage('go depth 22 movetime 8000');
    } else {
      // Opponent turn: quick position-eval pass only (never suggests opponent moves)
      this.worker.postMessage('go depth 14 movetime 1000');
    }

    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (this.activeRunId === runId && this.phase === 'main') {
        this.worker?.postMessage('stop');
      }
    }, isUserTurn ? 8800 : 1400);
  }

  private handleEngineMessage(line: string): void {
    if (line === 'readyok') {
      if (this.phase === 'stopping') {
        this.phase = 'idle';
        if (this.pendingStart) {
          const next = this.pendingStart;
          this.pendingStart = null;
          this.startMainSearch(next.fen, next.userColor, next.onUpdate);
        }
      }
      return;
    }

    if (line.startsWith('info ')) {
      if (this.phase !== 'main') return;
      const parsed = parseUciInfoLine(line);
      if (!parsed) return;
      this.pvMap.set(parsed.multipv, parsed);
      if (parsed.multipv === 1 && parsed.pv[0]) {
        this.latestBestMoveUci = parsed.pv[0];
      }
      this.onUpdateCb?.(this.buildSnapshot(true));
      return;
    }

    if (line.startsWith('bestmove ')) {
      this.clearWatchdog();
      if (this.phase === 'stopping') {
        // Wait for readyok sent immediately after stop
        return;
      }

      const bm = parseBestMoveLine(line);

      if (this.phase === 'main') {
        if (bm?.bestMove) {
          this.latestBestMoveUci = bm.bestMove;
        }

        const turn = new Chess(this.activeFen).turn();

        // Never suggest or emit opponent moves during opponent's turn;
        // finish cleanly after recording position eval for move grading & eval bar.
        if (turn !== this.activeUserColor) {
          this.latestThreatMove = null;
          this.phase = 'idle';
          this.onUpdateCb?.(this.buildSnapshot(false));
          return;
        }

        // If it's user's turn, run a quick <= 400ms opponent threat probe (null-move turn flip)
        const flippedFen = buildFlippedTurnFen(this.activeFen);
        if (flippedFen && this.worker) {
          const runId = this.activeRunId;
          this.phase = 'threat';
          this.pendingThreatProbe = { runId, flippedFen };
          // Emit current best move immediately while threat arrow resolves in <400ms
          this.onUpdateCb?.(this.buildSnapshot(true));

          this.worker.postMessage('setoption name MultiPV value 1');
          this.worker.postMessage(`position fen ${flippedFen}`);
          this.worker.postMessage('go depth 12 movetime 420');
          this.watchdogTimer = setTimeout(() => {
            if (this.activeRunId === runId && this.phase === 'threat') {
              this.worker?.postMessage('stop');
            }
          }, 700);
          return;
        }

        this.phase = 'idle';
        this.onUpdateCb?.(this.buildSnapshot(false));
        return;
      }

      if (this.phase === 'threat') {
        if (bm?.bestMove && this.pendingThreatProbe) {
          this.latestThreatMove = uciToMoveDetail(
            this.pendingThreatProbe.flippedFen,
            bm.bestMove
          );
        }
        this.pendingThreatProbe = null;
        this.phase = 'idle';
        this.onUpdateCb?.(this.buildSnapshot(false));
      }
    }
  }

  private buildSnapshot(isSearching: boolean): EngineAnalysisResult {
    const chess = new Chess(this.activeFen);
    const turn = chess.turn();
    const sign = turn === this.activeUserColor ? 1 : -1;

    const sortedPvs = Array.from(this.pvMap.values()).sort(
      (a, b) => a.multipv - b.multipv
    );
    const topPv = sortedPvs[0];

    const evalCpForUser =
      topPv && topPv.scoreCp !== null ? topPv.scoreCp * sign : null;
    const mateInForUser =
      topPv && topPv.mateIn !== null ? topPv.mateIn * sign : null;

    // Strictly suggest Best Move & MultiPV lines ONLY for the User's side (never for Opponent)
    const isUserTurn = turn === this.activeUserColor;
    const bestUci = isUserTurn ? (this.latestBestMoveUci ?? topPv?.pv[0] ?? null) : null;

    let bestMove: EngineAnalysisResult['bestMove'] = null;
    if (isUserTurn && bestUci) {
      const explained = explainBestMovePurpose(
        this.activeFen,
        bestUci,
        turn,
        topPv?.scoreCp ?? null,
        topPv?.mateIn ?? null
      );
      if (explained) {
        bestMove = {
          uci: bestUci,
          san: explained.san,
          from: explained.from,
          to: explained.to,
          purposes: explained.purposes,
        };
      }
    }

    const pvLines = isUserTurn
      ? sortedPvs.map((line) => ({
          multipv: line.multipv,
          depth: line.depth,
          evalCpForUser: line.scoreCp !== null ? line.scoreCp * sign : null,
          mateInForUser: line.mateIn !== null ? line.mateIn * sign : null,
          sanLine: uciLineToSan(this.activeFen, line.pv, 6),
          uciLine: line.pv.slice(0, 6),
        }))
      : [];

    return {
      fen: this.activeFen,
      userColor: this.activeUserColor,
      turn,
      depth: topPv?.depth ?? 0,
      elapsedMs: Math.round(performance.now() - this.activeStartTs),
      isSearching,
      multiThreaded: this.multiThreaded,
      evalCpForUser,
      mateInForUser,
      bestMove,
      opponentThreatMove: isUserTurn ? this.latestThreatMove : null,
      pvLines,
    };
  }

  dispose(): void {
    this.clearWatchdog();
    this.activeRunId++;
    this.phase = 'idle';
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
  }
}
