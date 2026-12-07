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
  RACING_KINGS_WIN_SCORE,
  RacingKingsSearcher,
  RacingKingsWorkerClient,
  selectRacingKingsOpeningVarietyMove,
} from '../src/engine/racingKingsEngine';
import { scanRacingKingsThreats } from '../src/engine/tacticalAnalyzer';
import type { EngineAnalysisResult, EnginePvLine } from '../src/engine/stockfishService';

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
    expect(out1.evalCpForUser).toBeGreaterThan(RACING_KINGS_WIN_SCORE - 10);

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
    expect(out2.evalCpForUser).toBeGreaterThan(RACING_KINGS_WIN_SCORE - 20);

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

  it('completes opening blitz search within 2.0s hard cap and withholds recommendations on Opponent turn', async () => {
    const searcher = new RacingKingsSearcher();
    const t0 = performance.now();
    const out = searcher.search(RACING_KINGS_INITIAL_FEN, {
      userColor: 'w',
      softBudgetMs: 1200,
      hardCapMs: 1800,
    });
    const wallMs = performance.now() - t0;

    expect(wallMs).toBeLessThan(2000);
    expect(out.depth).toBeGreaterThanOrEqual(3);
    expect(out.bestMove).not.toBeNull();
    expect(out.pvLines.length).toBeGreaterThanOrEqual(1);

    // Verify client never emits move recommendations on Opponent's turn
    const client = new RacingKingsWorkerClient();
    const snapshots: EngineAnalysisResult[] = [];
    // Turn is 'w', userColor is 'b' -> Opponent's turn!
    await client.analyzePosition(RACING_KINGS_INITIAL_FEN, 'b', (snap) => {
      snapshots.push(snap);
    });
    const finalSnap = snapshots[snapshots.length - 1];
    expect(finalSnap.isSearching).toBe(false);
    expect(finalSnap.bestMove).toBeNull();
    expect(finalSnap.pureBestMove).toBeNull();
    expect(finalSnap.pvLines).toHaveLength(0);
    client.dispose();
  });

  it('applies light early-move variety on plies 1-8 and locks #1 when race is sharp', () => {
    const state = parseRacingKingsFen(RACING_KINGS_INITIAL_FEN);
    const pvLines: EnginePvLine[] = [
      { multipv: 1, depth: 6, evalCpForUser: 24, mateInForUser: null, sanLine: ['Kg3'], uciLine: ['h2g3'] },
      { multipv: 2, depth: 6, evalCpForUser: 14, mateInForUser: null, sanLine: ['Nf3'], uciLine: ['e2f3'] },
      { multipv: 3, depth: 6, evalCpForUser: 6, mateInForUser: null, sanLine: ['Bf4'], uciLine: ['f2f4'] },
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
      pvLines,
      state,
      2,
      'w',
      'humanized',
      calmBreakdown,
      () => 0.1
    );
    expect(varied?.selectedPv.multipv).toBe(2);
    expect(varied?.strategy).toBe('opening_irregular');

    // Sharp race (userSafeSteps <= 3) must lock onto PV #1 even at early ply
    const sharpPick = selectRacingKingsOpeningVarietyMove(
      pvLines,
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
      pvLines,
      state,
      8,
      'w',
      'humanized',
      calmBreakdown,
      () => 0.1
    );
    expect(latePick?.selectedPv.multipv).toBe(1);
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
