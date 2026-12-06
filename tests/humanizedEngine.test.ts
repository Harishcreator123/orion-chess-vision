import { describe, expect, it } from 'vitest';
import {
  selectHumanizedExpertMove,
  type EnginePvLine,
} from '../src/engine/stockfishService';

const OPENING_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const WHITE_OPENING_FEN = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

function makePvLines(entries: Array<{ multipv: number; uci: string; san: string; cp: number | null; mate?: number | null }>): EnginePvLine[] {
  return entries.map((e) => ({
    multipv: e.multipv,
    depth: 20,
    evalCpForUser: e.cp,
    mateInForUser: e.mate ?? null,
    sanLine: [e.san],
    uciLine: [e.uci],
  }));
}

describe('Humanized Expert Move Selector (Anti-Pattern + Guardrails)', () => {
  it('picks sound 2nd/3rd candidate moves ~45% of the time in Moves 1-18 and rejects moves below -0.35 pawns', () => {
    const pvLines = makePvLines([
      { multipv: 1, uci: 'f1b5', san: 'Bb5', cp: 32 },
      { multipv: 2, uci: 'f1c4', san: 'Bc4', cp: 18 },
      { multipv: 3, uci: 'd2d4', san: 'd4', cp: -5 },
      { multipv: 4, uci: 'g2g4', san: 'g4', cp: -95 }, // drops below -35 cp -> must never be chosen
    ]);

    let nonTopCount = 0;
    const total = 400;
    for (let i = 0; i < total; i++) {
      // Deterministic evenly-spaced pseudo-rolls across [0, 1)
      const roll = (i + 0.5) / total;
      const pick = selectHumanizedExpertMove(pvLines, WHITE_OPENING_FEN, 3, 'w', () => roll);
      expect(pick).not.toBeNull();
      expect(pick!.chosenMultiPv).not.toBe(4);
      expect(['f1b5', 'f1c4', 'd2d4']).toContain(pick!.uci);
      if (pick!.chosenMultiPv > 1) nonTopCount++;
    }

    // Expect ~45% non-PV1 frequency
    expect(nonTopCount / total).toBeGreaterThan(0.4);
    expect(nonTopCount / total).toBeLessThan(0.5);
  });

  it('uses Safe Lead Cushion when ahead >= +150 cp while strictly preserving >= +120 cp', () => {
    const pvLines = makePvLines([
      { multipv: 1, uci: 'f1b5', san: 'Bb5', cp: 215 },
      { multipv: 2, uci: 'f1c4', san: 'Bc4', cp: 165 }, // 50 cp drop, >= 120 cp -> valid
      { multipv: 3, uci: 'd2d4', san: 'd4', cp: 130 },  // 85 cp drop, >= 120 cp -> valid
      { multipv: 4, uci: 'a2a3', san: 'a3', cp: 105 },  // < 120 cp -> must be excluded
    ]);

    const picked2 = selectHumanizedExpertMove(pvLines, WHITE_OPENING_FEN, 12, 'w', () => 0.1);
    expect(picked2?.chosenMultiPv).toBe(2);
    expect(picked2?.strategy).toBe('safe_lead_cushion');

    const picked3 = selectHumanizedExpertMove(pvLines, WHITE_OPENING_FEN, 12, 'w', () => 0.35);
    expect(picked3?.chosenMultiPv).toBe(3);
    expect(picked3?.strategy).toBe('safe_lead_cushion');

    // Never pick PV #4 (< +120 cp)
    for (let i = 0; i < 20; i++) {
      const res = selectHumanizedExpertMove(pvLines, WHITE_OPENING_FEN, 12, 'w', () => i / 20);
      expect(res?.chosenMultiPv).not.toBe(4);
    }
  });

  it('locks strictly onto PV #1 in tactical only-move positions (> 110 cp gap), behind eval, under attack/check, and Move 19+', () => {
    // 1. Tactical only-move (> 110 cp gap)
    const onlyMovePvs = makePvLines([
      { multipv: 1, uci: 'f1b5', san: 'Bb5', cp: 185 },
      { multipv: 2, uci: 'f1c4', san: 'Bc4', cp: 55 }, // 130 cp drop
    ]);
    const onlyPick = selectHumanizedExpertMove(onlyMovePvs, WHITE_OPENING_FEN, 6, 'w', () => 0.05);
    expect(onlyPick?.chosenMultiPv).toBe(1);
    expect(onlyPick?.strategy).toBe('guardrail_pv1');

    // 2. Behind in evaluation (< -35 cp)
    const behindPvs = makePvLines([
      { multipv: 1, uci: 'c7c5', san: 'c5', cp: -65 },
      { multipv: 2, uci: 'e7e5', san: 'e5', cp: -70 },
    ]);
    const behindPick = selectHumanizedExpertMove(behindPvs, OPENING_FEN, 2, 'b', () => 0.05);
    expect(behindPick?.chosenMultiPv).toBe(1);

    // 3. Endgame (Move 19+)
    const normalPvs = makePvLines([
      { multipv: 1, uci: 'f1b5', san: 'Bb5', cp: 45 },
      { multipv: 2, uci: 'f1c4', san: 'Bc4', cp: 35 },
      { multipv: 3, uci: 'd2d4', san: 'd4', cp: 25 },
    ]);
    const endgamePick = selectHumanizedExpertMove(normalPvs, WHITE_OPENING_FEN, 19, 'w', () => 0.05);
    expect(endgamePick?.chosenMultiPv).toBe(1);
    expect(endgamePick?.strategy).toBe('guardrail_pv1');

    // 4. Under check -> locks PV #1
    const checkFen = '4k3/8/8/8/8/8/4q3/4K2R w - - 0 1';
    const checkPvs = makePvLines([
      { multipv: 1, uci: 'e1e2', san: 'Kxe2', cp: 420 },
      { multipv: 2, uci: 'e1d1', san: 'Kd1', cp: 200 },
    ]);
    const checkPick = selectHumanizedExpertMove(checkPvs, checkFen, 10, 'w', () => 0.05);
    expect(checkPick?.chosenMultiPv).toBe(1);
  });
});
