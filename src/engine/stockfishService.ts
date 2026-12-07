import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import {
  buildFlippedTurnFen,
  explainBestMovePurpose,
  scanTacticalThreats,
} from './tacticalAnalyzer';
import {
  parseBestMoveLine,
  parseUciInfoLine,
  type UciPvLine,
} from './uciParser';

export type EnginePlaystyleMode = 'humanized' | 'pure';

export type HumanizedStrategyKind =
  | 'pure_engine'
  | 'guardrail_pv1'
  | 'opening_irregular'
  | 'safe_lead_cushion';

export interface EnginePvLine {
  multipv: number;
  depth: number;
  evalCpForUser: number | null;
  mateInForUser: number | null;
  sanLine: string[];
  uciLine: string[];
}

export interface EngineBestMove {
  uci: string;
  san: string;
  from: Square;
  to: Square;
  purposes: string[];
  chosenMultiPv?: number;
  strategy?: HumanizedStrategyKind;
  rationale?: string;
}

export interface HumanizedMoveSelection {
  selectedPv: EnginePvLine;
  uci: string;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  chosenMultiPv: number;
  strategy: HumanizedStrategyKind;
  rationale: string;
}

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
  bestMove: EngineBestMove | null;
  pureBestMove?: EngineBestMove | null;
  opponentThreatMove: {
    uci: string;
    san: string;
    from: Square;
    to: Square;
  } | null;
  pvLines: EnginePvLine[];
  engineName?: 'stockfish' | 'racing_kings';
}

export const MAIN_ANALYSIS_BUDGET_MS = 1400;
const GRACEFUL_STOP_MS = 1550;
export const HARD_WATCHDOG_MS = 1700;
const INFO_EMIT_THROTTLE_MS = 100;

function uciLineToSan(fen: string, uciMoves: string[], maxMoves = 6): string[] {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of uciMoves.slice(0, maxMoves)) {
    if (uci.length < 4) break;
    try {
      const m = chess.move({
        from: uci.slice(0, 2) as Square,
        to: uci.slice(2, 4) as Square,
        promotion: uci.length > 4 ? (uci[4] as PieceSymbol) : undefined,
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
): { uci: string; san: string; from: Square; to: Square; promotion?: PieceSymbol } | null {
  if (!uci || uci.length < 4) return null;
  const chess = new Chess(fen);
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const promotion = uci.length > 4 ? (uci[4] as PieceSymbol) : undefined;
  try {
    const m = chess.move({ from, to, promotion });
    return { uci, san: m.san, from, to, promotion };
  } catch {
    return null;
  }
}

function allowsImmediateMateInOne(fen: string, uci: string): boolean {
  if (!uci || uci.length < 4) return true;
  try {
    const after = new Chess(fen);
    after.move({
      from: uci.slice(0, 2) as Square,
      to: uci.slice(2, 4) as Square,
      promotion: uci.length > 4 ? (uci[4] as PieceSymbol) : undefined,
    });
    if (after.isCheckmate()) return false;
    return after.moves().some((san) => san.endsWith('#'));
  } catch {
    return true;
  }
}

/**
 * Selects a natural, human-like expert move across Stockfish MultiPV 4 candidates
 * while enforcing strict tactical, evaluation, and endgame guardrails.
 */
export function selectHumanizedExpertMove(
  pvLines: EnginePvLine[],
  fen: string,
  moveNumber: number,
  userColor: Color,
  rng: () => number = Math.random
): HumanizedMoveSelection | null {
  const sorted = [...pvLines].sort((a, b) => a.multipv - b.multipv);
  const pv1 = sorted[0];
  if (!pv1 || pv1.uciLine.length === 0) return null;

  const pv1Move = uciToMoveDetail(fen, pv1.uciLine[0]);
  if (!pv1Move) return null;

  const lockPv1 = (
    strategy: HumanizedStrategyKind,
    rationale: string
  ): HumanizedMoveSelection => ({
    selectedPv: pv1,
    uci: pv1Move.uci,
    san: pv1Move.san,
    from: pv1Move.from,
    to: pv1Move.to,
    promotion: pv1Move.promotion,
    chosenMultiPv: pv1.multipv,
    strategy,
    rationale,
  });

  // Guardrail 1: Endgame (Move 19+) locks strictly onto PV #1 to convert cleanly
  if (moveNumber >= 19) {
    return lockPv1('guardrail_pv1', 'Endgame conversion (Move 19+): locked to PV #1.');
  }

  // Guardrail 2: Under check, fork, or active enemy piece attack -> lock onto PV #1
  const chess = new Chess(fen);
  const scan = scanTacticalThreats(fen, userColor);
  const underSevereAttack =
    chess.inCheck() ||
    scan.inCheck ||
    scan.forks.length > 0 ||
    scan.directAttacks.some((a) => a.severity === 'critical' || a.severity === 'high');

  if (underSevereAttack) {
    return lockPv1(
      'guardrail_pv1',
      'Active check or tactical threat detected: locked to PV #1 defense.'
    );
  }

  // Guardrail 3: Forced mate lines or behind in evaluation (< -0.35) -> lock onto PV #1
  if (pv1.mateInForUser !== null) {
    return lockPv1('guardrail_pv1', 'Forced mate sequence active: locked to PV #1.');
  }
  const pv1Eval = pv1.evalCpForUser;
  if (pv1Eval === null || pv1Eval < -35) {
    return lockPv1(
      'guardrail_pv1',
      'Behind in evaluation: locked to PV #1 for maximum resilience.'
    );
  }

  // Guardrail 4: Tactical "only-move" position (PV #2 drops > 110 cp or loses to mate)
  const pv2 = sorted[1];
  if (!pv2 || pv2.uciLine.length === 0) {
    return lockPv1('guardrail_pv1', 'Single viable line available: locked to PV #1.');
  }
  if (pv2.mateInForUser !== null && pv2.mateInForUser < 0) {
    return lockPv1('guardrail_pv1', 'Only-move defense against mate: locked to PV #1.');
  }
  if (pv2.evalCpForUser !== null && pv1Eval - pv2.evalCpForUser > 110) {
    return lockPv1(
      'guardrail_pv1',
      `Tactical only-move (+${((pv1Eval - pv2.evalCpForUser) / 100).toFixed(2)} edge): locked to PV #1.`
    );
  }

  const roll = rng();

  // Mode A: Safe Lead Cushion (Ahead by >= +1.50 pawns)
  if (pv1Eval >= 150) {
    const safeCushionPool = sorted.slice(1, 4).filter((cand) => {
      if (cand.uciLine.length === 0) return false;
      if (cand.mateInForUser !== null || cand.evalCpForUser === null) return false;
      const drop = pv1Eval - cand.evalCpForUser;
      if (drop < 0 || drop > 95) return false;
      if (cand.evalCpForUser < 120) return false; // Must strictly preserve >= +1.20 pawns
      return !allowsImmediateMateInOne(fen, cand.uciLine[0]);
    });

    if (safeCushionPool.length > 0 && roll < 0.45) {
      const subRoll = roll / 0.45;
      const pickIdx =
        safeCushionPool.length === 1
          ? 0
          : subRoll < 0.62
            ? 0
            : Math.min(safeCushionPool.length - 1, 1 + Math.floor((subRoll - 0.62) * 3));
      const chosen = safeCushionPool[pickIdx];
      const detail = uciToMoveDetail(fen, chosen.uciLine[0]);
      if (detail) {
        const dropCp = pv1Eval - (chosen.evalCpForUser ?? pv1Eval);
        return {
          selectedPv: chosen,
          uci: detail.uci,
          san: detail.san,
          from: detail.from,
          to: detail.to,
          promotion: detail.promotion,
          chosenMultiPv: chosen.multipv,
          strategy: 'safe_lead_cushion',
          rationale: `Safe lead cushion (PV #${chosen.multipv}, -${(dropCp / 100).toFixed(2)}, preserves +${((chosen.evalCpForUser ?? 120) / 100).toFixed(2)}).`,
        };
      }
    }

    return lockPv1(
      'guardrail_pv1',
      'Holding winning lead cleanly with PV #1.'
    );
  }

  // Mode B: Opening & First-Half Irregularity (Moves 1–18)
  const openingPool = sorted.slice(1, 3).filter((cand) => {
    if (cand.uciLine.length === 0) return false;
    if (cand.mateInForUser !== null || cand.evalCpForUser === null) return false;
    const drop = pv1Eval - cand.evalCpForUser;
    if (drop < 0 || drop > 85) return false;
    if (cand.evalCpForUser < -35) return false; // Never drop below -0.35 pawns
    return !allowsImmediateMateInOne(fen, cand.uciLine[0]);
  });

  if (openingPool.length > 0 && roll < 0.45) {
    const subRoll = roll / 0.45;
    const chosen =
      openingPool.length >= 2 && subRoll >= 0.62 ? openingPool[1] : openingPool[0];
    const detail = uciToMoveDetail(fen, chosen.uciLine[0]);
    if (detail) {
      const dropCp = pv1Eval - (chosen.evalCpForUser ?? pv1Eval);
      return {
        selectedPv: chosen,
        uci: detail.uci,
        san: detail.san,
        from: detail.from,
        to: detail.to,
        promotion: detail.promotion,
        chosenMultiPv: chosen.multipv,
        strategy: 'opening_irregular',
        rationale: `Humanized anti-pattern pick (PV #${chosen.multipv}, ${dropCp} cp delta from #1).`,
      };
    }
  }

  return lockPv1(
    'guardrail_pv1',
    'Natural expert baseline selected PV #1.'
  );
}

function buildBestMovePayload(
  fen: string,
  turn: Color,
  pvLine: EnginePvLine,
  strategy: HumanizedStrategyKind,
  rationale: string
): EngineBestMove | null {
  const uci = pvLine.uciLine[0];
  if (!uci) return null;
  const explained = explainBestMovePurpose(
    fen,
    uci,
    turn,
    pvLine.evalCpForUser,
    pvLine.mateInForUser
  );
  if (!explained) return null;
  return {
    uci,
    san: explained.san,
    from: explained.from,
    to: explained.to,
    purposes: explained.purposes,
    chosenMultiPv: pvLine.multipv,
    strategy,
    rationale,
  };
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
  private lastProgressEmitTs = 0;
  private gracefulStopTimer: ReturnType<typeof setTimeout> | null = null;
  private hardWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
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
            worker.postMessage('setoption name MultiPV value 4');
            worker.postMessage('isready');
          }
          return;
        }

        if (!this.ready) {
          if (line === 'readyok') {
            clearTimeout(bootTimeout);
            this.ready = true;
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

  private clearTimers(): void {
    if (this.gracefulStopTimer !== null) {
      clearTimeout(this.gracefulStopTimer);
      this.gracefulStopTimer = null;
    }
    if (this.hardWatchdogTimer !== null) {
      clearTimeout(this.hardWatchdogTimer);
      this.hardWatchdogTimer = null;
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
      this.pendingStart = null;
      if (this.phase !== 'idle' && this.worker) {
        this.phase = 'stopping';
        this.worker.postMessage('stop');
        this.worker.postMessage('isready');
      } else {
        this.phase = 'idle';
      }
      this.clearTimers();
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
        pureBestMove: null,
        opponentThreatMove: null,
        pvLines: [],
      });
      return;
    }

    // Strictly NEVER calculate or suggest moves on the opponent's turn
    if (chess.turn() !== userColor) {
      this.activeRunId++;
      this.pendingStart = null;
      this.clearTimers();
      if (this.phase !== 'idle' && this.worker) {
        this.phase = 'stopping';
        this.worker.postMessage('stop');
        this.worker.postMessage('isready');
      } else {
        this.phase = 'idle';
      }
      onUpdate({
        fen,
        userColor,
        turn: chess.turn(),
        depth: 0,
        elapsedMs: 0,
        isSearching: false,
        multiThreaded: this.multiThreaded,
        evalCpForUser: null,
        mateInForUser: null,
        bestMove: null,
        pureBestMove: null,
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
      this.clearTimers();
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
    this.lastProgressEmitTs = this.activeStartTs;
    this.pvMap.clear();
    this.latestBestMoveUci = null;
    this.latestThreatMove = null;
    this.pendingThreatProbe = null;
    this.onUpdateCb = onUpdate;

    const isUserTurn = new Chess(fen).turn() === userColor;
    if (!isUserTurn) {
      this.phase = 'idle';
      onUpdate(this.buildSnapshot(false));
      return;
    }

    // Emit initial searching status with null bestMove (zero arrow flicker while thinking)
    onUpdate(this.buildSnapshot(true));

    this.worker.postMessage('setoption name MultiPV value 4');
    this.worker.postMessage(`position fen ${fen}`);
    // MultiPV 4 blitz search with 1.4s budget and 1.7s hard watchdog cap
    this.worker.postMessage(`go depth 20 movetime ${MAIN_ANALYSIS_BUDGET_MS}`);

    this.clearTimers();
    this.gracefulStopTimer = setTimeout(() => {
      if (this.activeRunId === runId && this.phase !== 'idle') {
        this.worker?.postMessage('stop');
      }
    }, GRACEFUL_STOP_MS);

    // Hard 1.7s watchdog cap guarantees fast 3+2 Blitz turnarounds
    this.hardWatchdogTimer = setTimeout(() => {
      if (this.activeRunId === runId && this.phase !== 'idle') {
        this.worker?.postMessage('stop');
        this.pendingThreatProbe = null;
        this.phase = 'idle';
        this.onUpdateCb?.(this.buildSnapshot(false));
      }
    }, HARD_WATCHDOG_MS);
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

      // Throttled progress update only (never emits intermediate candidate arrows)
      const now = performance.now();
      if (now - this.lastProgressEmitTs >= INFO_EMIT_THROTTLE_MS) {
        this.lastProgressEmitTs = now;
        this.onUpdateCb?.(this.buildSnapshot(true));
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      if (this.phase === 'stopping') {
        return;
      }

      const bm = parseBestMoveLine(line);

      if (this.phase === 'main') {
        if (bm?.bestMove) {
          this.latestBestMoveUci = bm.bestMove;
        }

        const turn = new Chess(this.activeFen).turn();

        // Never suggest or emit opponent moves during opponent's turn
        if (turn !== this.activeUserColor) {
          this.clearTimers();
          this.latestThreatMove = null;
          this.phase = 'idle';
          this.onUpdateCb?.(this.buildSnapshot(false));
          return;
        }

        // Optional quick opponent threat probe ONLY if well within the 1.7s hard budget
        const elapsed = performance.now() - this.activeStartTs;
        const remaining = HARD_WATCHDOG_MS - 200 - elapsed;
        const flippedFen = remaining >= 200 ? buildFlippedTurnFen(this.activeFen) : null;
        if (flippedFen && this.worker) {
          const runId = this.activeRunId;
          const probeBudget = Math.min(180, Math.floor(remaining));
          this.phase = 'threat';
          this.pendingThreatProbe = { runId, flippedFen };
          this.onUpdateCb?.(this.buildSnapshot(true));

          this.worker.postMessage('setoption name MultiPV value 1');
          this.worker.postMessage(`position fen ${flippedFen}`);
          this.worker.postMessage(`go depth 12 movetime ${probeBudget}`);
          return;
        }

        this.clearTimers();
        this.phase = 'idle';
        this.onUpdateCb?.(this.buildSnapshot(false));
        return;
      }

      if (this.phase === 'threat') {
        this.clearTimers();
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

    const isUserTurn = turn === this.activeUserColor;
    const elapsedMs = Math.round(performance.now() - this.activeStartTs);

    // Zero Flicker While Thinking: withhold bestMove and pvLines until search completes
    if (isSearching) {
      return {
        fen: this.activeFen,
        userColor: this.activeUserColor,
        turn,
        depth: topPv?.depth ?? 0,
        elapsedMs,
        isSearching: true,
        multiThreaded: this.multiThreaded,
        evalCpForUser: null,
        mateInForUser: null,
        bestMove: null,
        pureBestMove: null,
        opponentThreatMove: null,
        pvLines: [],
      };
    }

    const pvLines: EnginePvLine[] = isUserTurn
      ? sortedPvs.slice(0, 4).map((line) => ({
          multipv: line.multipv,
          depth: line.depth,
          evalCpForUser: line.scoreCp !== null ? line.scoreCp * sign : null,
          mateInForUser: line.mateIn !== null ? line.mateIn * sign : null,
          sanLine: uciLineToSan(this.activeFen, line.pv, 6),
          uciLine: line.pv.slice(0, 6),
        }))
      : [];

    // Ensure PV #1 carries authoritative bestmove if info lines lacked PV #1
    if (isUserTurn && pvLines.length === 0 && this.latestBestMoveUci) {
      pvLines.push({
        multipv: 1,
        depth: topPv?.depth ?? 0,
        evalCpForUser,
        mateInForUser,
        sanLine: uciLineToSan(this.activeFen, [this.latestBestMoveUci], 1),
        uciLine: [this.latestBestMoveUci],
      });
    }

    let pureBestMove: EngineBestMove | null = null;
    let bestMove: EngineBestMove | null = null;

    if (isUserTurn && pvLines.length > 0) {
      pureBestMove = buildBestMovePayload(
        this.activeFen,
        turn,
        pvLines[0],
        'pure_engine',
        'Pure 3500+ Stockfish 19 PV #1 engine line.'
      );

      const moveNumber = chess.moveNumber();
      const humanized = selectHumanizedExpertMove(
        pvLines,
        this.activeFen,
        moveNumber,
        this.activeUserColor
      );
      if (humanized) {
        bestMove = buildBestMovePayload(
          this.activeFen,
          turn,
          humanized.selectedPv,
          humanized.strategy,
          humanized.rationale
        );
      } else {
        bestMove = pureBestMove;
      }
    }

    return {
      fen: this.activeFen,
      userColor: this.activeUserColor,
      turn,
      depth: topPv?.depth ?? 0,
      elapsedMs,
      isSearching: false,
      multiThreaded: this.multiThreaded,
      evalCpForUser,
      mateInForUser,
      bestMove,
      pureBestMove,
      opponentThreatMove: isUserTurn ? this.latestThreatMove : null,
      pvLines,
    };
  }

  dispose(): void {
    this.clearTimers();
    this.activeRunId++;
    this.phase = 'idle';
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
  }
}
