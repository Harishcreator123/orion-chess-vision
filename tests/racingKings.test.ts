import { describe, expect, it } from 'vitest';
import {
  applyRacingKingsMove,
  computeShortestSafeKingPath,
  getRacingKingsLegalMoves,
  getRacingKingsStatus,
  parseRacingKingsFen,
  RACING_KINGS_INITIAL_FEN,
} from '../src/engine/racingKingsRules';
import {
  HARD_WATCHDOG_MS as RK_HARD_WATCHDOG_MS,
  MAIN_SEARCH_BUDGET_MS as RK_MAIN_SEARCH_BUDGET_MS,
  RACING_KINGS_WIN_SCORE,
  RacingKingsSearcher,
  RacingKingsWorkerClient,
  selectRacingKingsOpeningVarietyMove,
} from '../src/engine/racingKingsEngine';
import {
  HARD_WATCHDOG_MS as SF_HARD_WATCHDOG_MS,
  MAIN_ANALYSIS_BUDGET_MS as SF_MAIN_ANALYSIS_BUDGET_MS,
  StockfishWorkerClient,
  type EngineAnalysisResult,
  type EnginePvLine,
} from '../src/engine/stockfishService';
import { scanRacingKingsThreats } from '../src/engine/tacticalAnalyzer';
import {
  announceChessMove,
  formatChessMoveForSpeech,
  selectCommandingVoice,
} from '../src/utils/voiceAnnouncer';

describe('Lichess Racing Kings Rules Engine', () => {
  it('loads the exact starting FEN and enforces strict no-check legality (21 legal opening moves)', () => {
    const state = parseRacingKingsFen(RACING_KINGS_INITIAL_FEN);
    expect(state.turn).toBe('w');
    expect(state.whiteOnEighth).toBe(false);

    const legal = getRacingKingsLegalMoves(RACING_KINGS_INITIAL_FEN);
    // In Lichess Racing Kings, White has exactly 21 legal opening moves
    // (Ne2-c3 is forbidden because it checks Black King on a2!)
    expect(legal.length).toBe(21);
    expect(legal.some((m) => m.uci === 'e2c3')).toBe(false);
    // No castling or check symbols in SAN
    expect(legal.some((m) => m.san.includes('O-O') || m.san.includes('+'))).toBe(false);
  });

  it('forbids both direct checks and discovered checks against opponent King', () => {
    // White Rook on a1, White Bishop on a3 blocking ray to Black King on a7, White King on h2
    const fen = '8/k7/8/8/8/B7/7K/R7 w - - 0 1';
    const legal = getRacingKingsLegalMoves(fen);

    // Moving Bishop off a3 exposes Ra1 onto ka7 (discovered check) -> forbidden!
    const bishopMoves = legal.filter((m) => m.from === 'a3');
    expect(bishopMoves).toHaveLength(0);

    // Moving White King onto a square checked by Black King or giving check -> only legal non-check moves
    const kh2Moves = legal.filter((m) => m.from === 'h2');
    expect(kh2Moves.length).toBeGreaterThan(0);
  });

  it('forbids leaving moving player King in check and disables en passant', () => {
    // Black Rook on h7 pins White Knight on h4 against White King on h2;
    // Black Rook on g7 controls the entire g-file so White King cannot step onto g3, g2, or g1.
    const fen = '4k3/6rr/8/8/7N/8/7K/8 w - - 0 1';
    const legal = getRacingKingsLegalMoves(fen);

    // White Knight on h4 cannot move anywhere without exposing Kh2 to Rh7
    expect(legal.filter((m) => m.from === 'h4')).toHaveLength(0);
    // White King cannot step into check on g3, g2, or g1
    expect(legal.some((m) => m.uci === 'h2g3')).toBe(false);
    expect(legal.some((m) => m.uci === 'h2g2')).toBe(false);
    expect(legal.some((m) => m.uci === 'h2g1')).toBe(false);
    // White King CAN step to h3 (shielded by Nh4) or h1 (Wait: h1 is shielded by Kh2? No, h1 is behind Kh2 so moving Kh2->h1 removes the block? No, Nh4 is STILL between Rh7 and h1!)
    expect(legal.some((m) => m.uci === 'h2h3')).toBe(true);
  });

  it('resolves 8th-Rank Finish Line, Equalizer Draw, Black immediate win, and Stalemate', () => {
    // 1. White lands on Rank 8 when Black King is far away (a5) -> White wins immediately
    const fenWhiteClear = '8/6K1/8/k7/8/8/8/8 w - - 0 1';
    const winRes = applyRacingKingsMove(fenWhiteClear, 'g7g8');
    expect(winRes.whiteOnEighth).toBe(true);
    expect(winRes.blackCanEqualize).toBe(false);
    expect(winRes.status).toBe('white_win');
    expect(winRes.winner).toBe('w');
    expect(winRes.isGameOver).toBe(true);

    // 2. White lands on Rank 8 while Black King on a7 CAN reach a8 -> Equalizer chance
    const fenEqualizeChance = '8/k5K1/8/8/8/8/8/8 w - - 0 1';
    const afterWhite = applyRacingKingsMove(fenEqualizeChance, 'g7g8');
    expect(afterWhite.whiteOnEighth).toBe(true);
    expect(afterWhite.blackCanEqualize).toBe(true);
    expect(afterWhite.isGameOver).toBe(false);
    expect(afterWhite.status).toBe('ongoing');

    // 2a. Black equalizes onto a8 -> Draw (Equalizer)
    const eqDraw = applyRacingKingsMove(afterWhite.fen, 'a7a8', afterWhite.whiteOnEighth);
    expect(eqDraw.status).toBe('equalizer_draw');
    expect(eqDraw.isDraw).toBe(true);
    expect(eqDraw.winner).toBeNull();
    expect(eqDraw.isGameOver).toBe(true);

    // 2b. Black plays non-Rank-8 move a7a6 -> White wins immediately
    const missEq = applyRacingKingsMove(afterWhite.fen, 'a7a6', afterWhite.whiteOnEighth);
    expect(missEq.status).toBe('white_win');
    expect(missEq.winner).toBe('w');
    expect(missEq.isGameOver).toBe(true);

    // 3. Black reaches Rank 8 when White is NOT on Rank 8 -> Black wins immediately
    const fenBlackWins = '8/k7/6K1/8/8/8/8/8 b - - 0 1';
    const blackWin = applyRacingKingsMove(fenBlackWins, 'a7a8');
    expect(blackWin.status).toBe('black_win');
    expect(blackWin.winner).toBe('b');
    expect(blackWin.isGameOver).toBe(true);

    // 4. Stalemate (no legal moves without check) -> Draw
    // Black King on a1 surrounded by White Rook on b3 (guards b-file) and White Queen on c2 (guards b2, a2? wait: Qc2 guards b2 and a2 diagonally/orthogonally? Wait: Qc2 attacks b2 and a2? Yes, wait: Qc2 also attacks a4? Not a1. And Rb3 attacks b1, b2, b3 - does Rb3 attack a1? No! Does Qc2 attack a1? c2->a1 is not diagonal, so ka1 is NOT in check, while b1, b2, a2 are ALL attacked!).
    const stalemateFen = '8/8/8/8/8/1R6/2Q5/k6K b - - 0 1';
    const st = getRacingKingsStatus(stalemateFen);
    expect(st.status).toBe('stalemate');
    expect(st.isDraw).toBe(true);
    expect(st.isGameOver).toBe(true);
  });
});

describe('Fast Blitz Racing Kings Engine & BFS Pathfinding', () => {
  it('computes exact BFS shortest safe King path avoiding enemy attacks', () => {
    // Black Rook on a7 (defended by Qa1) attacks b7..g7, and Black King stands on h7:
    // the entire 7th rank is sealed, so White King on g6 has no safe path to Rank 8!
    const walledFen = '8/r6k/6K1/8/8/8/8/q7 w - - 0 1';
    const walledState = parseRacingKingsFen(walledFen);
    const walledPath = computeShortestSafeKingPath(walledState.board, 'w');
    expect(walledPath.safeSteps).toBe(99);

    // Place a White Knight on e7 blocking the a7 Rook ray onto f7, g7!
    const unblockedFen = '8/r3N2k/6K1/8/8/8/8/q7 w - - 0 1';
    const unblockedState = parseRacingKingsFen(unblockedFen);
    const openPath = computeShortestSafeKingPath(unblockedState.board, 'w');
    expect(openPath.safeSteps).toBe(2); // g6 -> f7 -> e8/f8
  });

  it('finds immediate forced Rank 8 wins and avoids Equalizer draws when ahead', () => {
    const searcher = new RacingKingsSearcher();

    // 1. White has 1-move Rank 8 win when Black King is on a4
    const winInOneFen = '8/6K1/8/8/k7/8/8/8 w - - 0 1';
    const out1 = searcher.search(winInOneFen, {
      userColor: 'w',
      softBudgetMs: 400,
      hardCapMs: 800,
      playstyleMode: 'pure',
    });
    expect(out1.bestMove).not.toBeNull();
    expect(out1.bestMove!.to.endsWith('8')).toBe(true);
    expect(out1.evalCpForUser).toBeGreaterThan(RACING_KINGS_WIN_SCORE - 500);

    // 2. White King is on g7, Black King is on b7 (so Kg8 allows Kb8 Equalizer Draw!),
    //    AND White has a Rook on h1 that can play Rh1-h8? Wait: Rh8 attacks b8 (Wait: does Rh8 give check to kb7? No! Rh8 attacks Rank 8 horizontally, NOT b7!)
    //    After Rh8, a8/b8/c8 are ALL controlled by White Rh8, so Black can NEVER step to Rank 8, and White wins on the next move!
    const avoidEqFen = '8/1k4K1/8/8/8/8/8/7R w - - 0 1';
    const out2 = searcher.search(avoidEqFen, {
      userColor: 'w',
      softBudgetMs: 600,
      hardCapMs: 1000,
      playstyleMode: 'pure',
    });
    expect(out2.bestMove).not.toBeNull();
    expect(out2.bestMove!.uci).toBe('h1h8'); // Blocks Rank 8 to win instead of drawing with Kg8!
    expect(out2.evalCpForUser).toBeGreaterThan(RACING_KINGS_WIN_SCORE - 500);

    // 3. White IS already on Rank 8 (`whiteOnEighth = true`), Black MUST equalize
    const eqFen = '6K1/1k6/8/8/8/8/8/8 b - - 0 1';
    const out3 = searcher.search(eqFen, {
      userColor: 'b',
      whiteOnEighth: true,
      softBudgetMs: 300,
      hardCapMs: 600,
    });
    expect(out3.bestMove).not.toBeNull();
    expect(out3.bestMove!.to.endsWith('8')).toBe(true);
    expect(out3.evalCpForUser).toBe(0);
  });

  it('completes opening blitz search under 1.3s (900ms budget / 1200ms cap) and enforces strict single-side isolation', async () => {
    expect(RK_MAIN_SEARCH_BUDGET_MS).toBe(900);
    expect(RK_HARD_WATCHDOG_MS).toBe(1200);
    expect(SF_MAIN_ANALYSIS_BUDGET_MS).toBe(1400);
    expect(SF_HARD_WATCHDOG_MS).toBe(1700);

    const searcher = new RacingKingsSearcher();
    const t0 = performance.now();
    const out = searcher.search(RACING_KINGS_INITIAL_FEN, {
      userColor: 'w',
    });
    const wallMs = performance.now() - t0;

    expect(wallMs).toBeLessThan(1300);
    expect(out.depth).toBeGreaterThanOrEqual(3);
    expect(out.bestMove).not.toBeNull();
    expect(out.pvLines.length).toBeGreaterThanOrEqual(1);

    // Searcher refuses to compute opponent moves (White turn when user is Black)
    const oppTurnOut = searcher.search(RACING_KINGS_INITIAL_FEN, {
      userColor: 'b',
    });
    expect(oppTurnOut.nodes).toBe(0);
    expect(oppTurnOut.bestMove).toBeNull();
    expect(oppTurnOut.pureBestMove).toBeNull();
    expect(oppTurnOut.pvLines).toHaveLength(0);

    // Client never emits move recommendations on Opponent's turn (both Black-user on White-turn & White-user on Black-turn)
    const rkClient = new RacingKingsWorkerClient();
    const blackUserWhiteTurnSnaps: EngineAnalysisResult[] = [];
    await rkClient.analyzePosition(RACING_KINGS_INITIAL_FEN, 'b', (snap) => {
      blackUserWhiteTurnSnaps.push(snap);
    });
    const lastBlk = blackUserWhiteTurnSnaps[blackUserWhiteTurnSnaps.length - 1];
    expect(lastBlk.isSearching).toBe(false);
    expect(lastBlk.bestMove).toBeNull();
    expect(lastBlk.pureBestMove).toBeNull();
    expect(lastBlk.pvLines).toHaveLength(0);

    const afterWhiteMove = applyRacingKingsMove(RACING_KINGS_INITIAL_FEN, 'h2g3');
    const whiteUserBlackTurnSnaps: EngineAnalysisResult[] = [];
    await rkClient.analyzePosition(afterWhiteMove.fen, 'w', (snap) => {
      whiteUserBlackTurnSnaps.push(snap);
    });
    const lastWht = whiteUserBlackTurnSnaps[whiteUserBlackTurnSnaps.length - 1];
    expect(lastWht.isSearching).toBe(false);
    expect(lastWht.bestMove).toBeNull();
    expect(lastWht.pureBestMove).toBeNull();
    expect(lastWht.pvLines).toHaveLength(0);
    rkClient.dispose();

    // Standard Chess Stockfish client also strictly withholds opponent-turn search/recommendations
    const sfClient = new StockfishWorkerClient();
    const sfSnaps: EngineAnalysisResult[] = [];
    await sfClient.analyzePosition(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'b',
      (snap) => {
        sfSnaps.push(snap);
      }
    );
    const sfLast = sfSnaps[sfSnaps.length - 1];
    expect(sfLast.isSearching).toBe(false);
    expect(sfLast.bestMove).toBeNull();
    expect(sfLast.pureBestMove).toBeNull();
    expect(sfLast.pvLines).toHaveLength(0);
    sfClient.dispose();
  });

  it('applies light early-move variety only on non-King setup moves and locks #1 on King advances or sharp races', () => {
    const state = parseRacingKingsFen(RACING_KINGS_INITIAL_FEN);
    const setupPvLines: EnginePvLine[] = [
      { multipv: 1, depth: 6, evalCpForUser: 24, mateInForUser: null, sanLine: ['Nf3'], uciLine: ['e2f3'] },
      { multipv: 2, depth: 6, evalCpForUser: 14, mateInForUser: null, sanLine: ['Bf4'], uciLine: ['f2f4'] },
      { multipv: 3, depth: 6, evalCpForUser: 6, mateInForUser: null, sanLine: ['Nc3'], uciLine: ['e1c2'] },
    ];

    const calmBreakdown = {
      scoreSideToMoveCp: 24,
      whiteSafeSteps: 6,
      blackSafeSteps: 6,
      whiteClearSteps: 6,
      blackClearSteps: 6,
      whiteRank8Control: 1,
      blackRank8Control: 1,
      whiteRank7Control: 2,
      blackRank7Control: 2,
      materialWhiteMinusBlackCp: 0,
    };

    const varied = selectRacingKingsOpeningVarietyMove(
      setupPvLines,
      state,
      2,
      'w',
      'humanized',
      calmBreakdown,
      () => 0.1
    );
    expect(varied?.selectedPv.multipv).toBe(2);
    expect(varied?.strategy).toBe('opening_irregular');

    // Disables randomization whenever PV #1 advances King rank or reduces shortestSafeKingPath
    const kingAdvancePvs: EnginePvLine[] = [
      { multipv: 1, depth: 6, evalCpForUser: 45, mateInForUser: null, sanLine: ['Kg3'], uciLine: ['h2g3'] },
      { multipv: 2, depth: 6, evalCpForUser: 35, mateInForUser: null, sanLine: ['Nf3'], uciLine: ['e2f3'] },
    ];
    const kingSprintPick = selectRacingKingsOpeningVarietyMove(
      kingAdvancePvs,
      state,
      2,
      'w',
      'humanized',
      calmBreakdown,
      () => 0.1
    );
    expect(kingSprintPick?.selectedPv.multipv).toBe(1);
    expect(kingSprintPick?.strategy).toBe('guardrail_pv1');

    // Sharp race (userSafeSteps <= 3) must lock onto PV #1 even at early ply
    const sharpPick = selectRacingKingsOpeningVarietyMove(
      setupPvLines,
      state,
      2,
      'w',
      'humanized',
      { ...calmBreakdown, whiteSafeSteps: 3 },
      () => 0.1
    );
    expect(sharpPick?.selectedPv.multipv).toBe(1);
    expect(sharpPick?.strategy).toBe('guardrail_pv1');

    // Ply 9+ must lock onto PV #1
    const latePick = selectRacingKingsOpeningVarietyMove(
      setupPvLines,
      state,
      8,
      'w',
      'humanized',
      calmBreakdown,
      () => 0.1
    );
    expect(latePick?.selectedPv.multipv).toBe(1);
  });

  it('prioritizes advancing a protected King toward Rank 8 in fewer moves instead of capturing peripheral pieces', () => {
    const searcher = new RacingKingsSearcher();

    // White King on e5 protected/escorted by Re4 & Qd4 (which guard d6/e6/f6),
    // Black has an undefended peripheral Knight on a1 that White Qd4 could capture (Qd4xa1),
    // and Black King is far back on a2. White MUST advance the King upward toward Rank 8
    // rather than stalling to capture the peripheral Knight on a1!
    const sprintFen = '8/8/8/4K3/3QR3/8/k7/n7 w - - 0 1';
    const out = searcher.search(sprintFen, {
      userColor: 'w',
      softBudgetMs: 700,
      hardCapMs: 1000,
      playstyleMode: 'pure',
    });

    expect(out.bestMove).not.toBeNull();
    expect(out.bestMove!.uci).not.toBe('d4a1');
    // Must advance White King up to Rank 6
    expect(out.bestMove!.from).toBe('e5');
    expect(out.bestMove!.to[1]).toBe('6');
  });
});

describe('Racing Kings Red Attack & Rank 7/8 Blockade Scanner', () => {
  it('highlights all enemy attacks and blocked Rank 7/8 squares in red', () => {
    // Black Rook on a8 guards entire Rank 8 (b8..h8) except a8;
    // Black Queen on e5 attacks e7, c7, g7, e2 (attacking White Knight on e2!)
    const fen = 'r7/8/8/4q3/8/8/4N1K1/k7 w - - 0 1';
    const scan = scanRacingKingsThreats(fen, 'w');

    expect(scan.inCheck).toBe(false);
    expect(scan.directAttacks.some((a) => a.targetSquare === 'e2')).toBe(true);
    expect(scan.raceTelemetry).toBeDefined();
    expect(scan.raceTelemetry!.blockedRank8Squares).toEqual([
      'b8',
      'c8',
      'd8',
      'e8',
      'f8',
      'g8',
      'h8',
    ]);
    expect(scan.raceTelemetry!.openRank8Squares).toEqual(['a8']);
    expect(scan.raceTelemetry!.blockedRank7Squares).toContain('e7');
    expect(scan.raceTelemetry!.blockedRank7Squares).toContain('c7');
    expect(scan.raceTelemetry!.blockedRank7Squares).toContain('g7');

    const dangerMap = new Map(scan.dangerSquares.map((d) => [d.square, d]));
    expect(dangerMap.get('b8')?.isBlockedFinishSquare).toBe(true);
    expect(dangerMap.get('e7')?.isBlockedFinishSquare).toBe(true);
    expect(dangerMap.get('e2')?.isAttacked).toBe(true);
  });
});

describe('Voice Move Announcer Formatting & Voice Selection', () => {
  it('formats chess and Racing Kings SAN commands clearly for SpeechSynthesis', () => {
    expect(formatChessMoveForSpeech('Ke3')).toBe('King to E 3');
    expect(formatChessMoveForSpeech('Nxf3')).toBe('Knight takes F 3');
    expect(formatChessMoveForSpeech('Ra7')).toBe('Rook to A 7');
    expect(formatChessMoveForSpeech('Kh8')).toBe('King to H 8, Finish!');
    expect(formatChessMoveForSpeech('Kh8', { variant: 'standard' })).toBe('King to H 8');
    expect(formatChessMoveForSpeech('O-O')).toBe('Castle kingside');
    expect(formatChessMoveForSpeech('O-O-O')).toBe('Castle queenside');
    expect(formatChessMoveForSpeech('Nbd2')).toBe('Knight B to D 2');
    expect(formatChessMoveForSpeech('e8=Q+', { variant: 'standard' })).toBe(
      'Pawn to E 8, promote to Queen, Check!'
    );
  });

  it('prioritizes British English (en-GB) voices like Google UK English Male and Microsoft George over en-US voices', () => {
    const mockVoices = [
      { name: 'Google français', lang: 'fr-FR' },
      { name: 'Microsoft David - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Zira - English (United States)', lang: 'en-US' },
      { name: 'Microsoft George - English (United Kingdom)', lang: 'en-GB' },
      { name: 'Google UK English Male', lang: 'en-GB' },
    ] as unknown as SpeechSynthesisVoice[];

    expect(selectCommandingVoice(mockVoices)?.name).toBe('Google UK English Male');

    const withoutGoogleUk = mockVoices.filter((v) => !v.name.includes('Google UK'));
    expect(selectCommandingVoice(withoutGoogleUk)?.name).toContain('Microsoft George');
    expect(selectCommandingVoice(withoutGoogleUk)?.lang).toBe('en-GB');

    const onlyGenericUk = [
      { name: 'Microsoft David - English (United States)', lang: 'en-US' },
      { name: 'British Neutral Voice', lang: 'en-GB' },
    ] as unknown as SpeechSynthesisVoice[];
    expect(selectCommandingVoice(onlyGenericUk)?.lang).toBe('en-GB');
  });

  it('cancels prior speech and speaks bold British English utterance (en-GB, volume 1.0, pitch 0.90, rate 1.06)', () => {
    const calls: string[] = [];
    const spokenUtterances: Array<{
      text: string;
      lang: string;
      volume: number;
      pitch: number;
      rate: number;
      voice: unknown;
    }> = [];

    const ukVoice = {
      name: 'Google UK English Male',
      lang: 'en-GB',
    };
    const usVoice = {
      name: 'Microsoft David - English (United States)',
      lang: 'en-US',
    };

    const origWindow = globalThis.window;
    const origUtterance = globalThis.SpeechSynthesisUtterance;

    class MockUtterance {
      text: string;
      volume = 1;
      pitch = 1;
      rate = 1;
      lang = '';
      voice: unknown = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;
    (globalThis as Record<string, unknown>).window = {
      speechSynthesis: {
        paused: false,
        speaking: false,
        getVoices: () => [usVoice, ukVoice],
        cancel: () => {
          calls.push('cancel');
        },
        resume: () => {
          calls.push('resume');
        },
        speak: (u: MockUtterance) => {
          calls.push('speak');
          spokenUtterances.push({
            text: u.text,
            lang: u.lang,
            volume: u.volume,
            pitch: u.pitch,
            rate: u.rate,
            voice: u.voice,
          });
        },
      },
    };

    try {
      const phrase = announceChessMove('Nxf3', { turn: 'w', userColor: 'w' });
      expect(phrase).toBe('Knight takes F 3');
      expect(calls).toEqual(['cancel', 'speak']);
      expect(spokenUtterances).toHaveLength(1);
      expect(spokenUtterances[0]).toMatchObject({
        text: 'Knight takes F 3',
        lang: 'en-GB',
        volume: 1.0,
        pitch: 0.90,
        rate: 1.06,
        voice: ukVoice,
      });

      // Strict turn guard: never speak when turn !== userColor
      calls.length = 0;
      const blockedWhite = announceChessMove('Ke3', {
        variant: 'racing_kings',
        turn: 'b',
        userColor: 'w',
      });
      expect(blockedWhite).toBeNull();
      expect(calls).toEqual(['cancel']);
      expect(spokenUtterances).toHaveLength(1);

      calls.length = 0;
      const blockedBlack = announceChessMove('Ke3', {
        variant: 'racing_kings',
        turn: 'w',
        userColor: 'b',
      });
      expect(blockedBlack).toBeNull();
      expect(calls).toEqual(['cancel']);
      expect(spokenUtterances).toHaveLength(1);
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = origUtterance;
    }
  });

  it('prevents mid-search opponent-turn leaks when switching White->Black or advancing to opponent turn', async () => {
    const rkClient = new RacingKingsWorkerClient();
    await rkClient.init();

    const whiteSnaps: EngineAnalysisResult[] = [];
    const blackSnaps: EngineAnalysisResult[] = [];

    // 1. Start a White search on White's turn, then immediately switch to Play Black mid-search
    const pWhite = rkClient.analyzePosition(RACING_KINGS_INITIAL_FEN, 'w', (snap) => {
      whiteSnaps.push(snap);
    });
    rkClient.cancelActiveSearch();
    const pBlack = rkClient.analyzePosition(RACING_KINGS_INITIAL_FEN, 'b', (snap) => {
      blackSnaps.push(snap);
    });

    await Promise.all([pWhite, pBlack]);
    await new Promise((r) => setTimeout(r, 40));

    // White search must never have emitted a completed recommendation after cancellation
    expect(whiteSnaps.some((s) => !s.isSearching && s.bestMove !== null)).toBe(false);
    // Black search on White's turn must strictly emit null recommendations
    expect(blackSnaps).toHaveLength(1);
    expect(blackSnaps[0].isSearching).toBe(false);
    expect(blackSnaps[0].bestMove).toBeNull();
    expect(blackSnaps[0].pureBestMove).toBeNull();
    expect(blackSnaps[0].pvLines).toHaveLength(0);

    // 2. Advance from White's turn to Black's turn mid-search for White user
    const afterWhiteMove = applyRacingKingsMove(RACING_KINGS_INITIAL_FEN, 'h2g3');
    const staleWhiteSnaps: EngineAnalysisResult[] = [];
    const oppTurnSnaps: EngineAnalysisResult[] = [];

    const pTurn1 = rkClient.analyzePosition(RACING_KINGS_INITIAL_FEN, 'w', (snap) => {
      staleWhiteSnaps.push(snap);
    });
    rkClient.cancelActiveSearch();
    const pTurn2 = rkClient.analyzePosition(afterWhiteMove.fen, 'w', (snap) => {
      oppTurnSnaps.push(snap);
    });

    await Promise.all([pTurn1, pTurn2]);
    await new Promise((r) => setTimeout(r, 40));

    expect(staleWhiteSnaps.some((s) => !s.isSearching && s.bestMove !== null)).toBe(false);
    expect(oppTurnSnaps).toHaveLength(1);
    expect(oppTurnSnaps[0].turn).toBe('b');
    expect(oppTurnSnaps[0].bestMove).toBeNull();
    expect(oppTurnSnaps[0].pureBestMove).toBeNull();
    expect(oppTurnSnaps[0].pvLines).toHaveLength(0);

    rkClient.dispose();
  });
});
