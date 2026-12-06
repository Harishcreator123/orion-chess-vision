import { describe, expect, it } from 'vitest';
import {
  evaluateUserMoveFromPreAnalysis,
  finalizeMoveGradeFromPostEval,
} from '../src/engine/moveGrading';
import type { EngineAnalysisResult } from '../src/engine/stockfishService';

function mockAnalysis(
  pvLines: EngineAnalysisResult['pvLines']
): EngineAnalysisResult {
  return {
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    userColor: 'w',
    turn: 'w',
    depth: 20,
    elapsedMs: 1200,
    isSearching: false,
    multiThreaded: true,
    evalCpForUser: pvLines[0]?.evalCpForUser ?? 0,
    mateInForUser: pvLines[0]?.mateInForUser ?? null,
    bestMove: null,
    opponentThreatMove: null,
    pvLines,
  };
}

describe('User Move Grading (! Great Move / ★ Best Move)', () => {
  it('awards ! Great Move when top engine move has >=85cp edge or forced mate', () => {
    const pre = mockAnalysis([
      {
        multipv: 1,
        depth: 20,
        evalCpForUser: 240,
        mateInForUser: null,
        sanLine: ['Nxf7'],
        uciLine: ['g5f7'],
      },
      {
        multipv: 2,
        depth: 20,
        evalCpForUser: 45,
        mateInForUser: null,
        sanLine: ['O-O'],
        uciLine: ['e1g1'],
      },
    ]);

    const res = evaluateUserMoveFromPreAnalysis({
      moveNumber: 5,
      piece: 'n',
      uci: 'g5f7',
      san: 'Nxf7',
      from: 'g5',
      to: 'f7',
      preAnalysis: pre,
    });
    expect(res.grade).toBe('great');
    expect(res.badgeLabel).toBe('! Great Move');
    expect(res.cpLoss).toBe(0);
  });

  it('awards ★ Best Move when centipawn loss <= 15 cp across MultiPV lines', () => {
    const pre = mockAnalysis([
      {
        multipv: 1,
        depth: 20,
        evalCpForUser: 38,
        mateInForUser: null,
        sanLine: ['e4'],
        uciLine: ['e2e4'],
      },
      {
        multipv: 2,
        depth: 20,
        evalCpForUser: 27,
        mateInForUser: null,
        sanLine: ['d4'],
        uciLine: ['d2d4'],
      },
    ]);

    const res = evaluateUserMoveFromPreAnalysis({
      moveNumber: 1,
      piece: 'p',
      uci: 'd2d4',
      san: 'd4',
      from: 'd2',
      to: 'd4',
      preAnalysis: pre,
    });
    expect(res.grade).toBe('best');
    expect(res.badgeLabel).toBe('★ Best Move');
    expect(res.cpLoss).toBe(11);
  });

  it('refines unfinalized non-MultiPV moves from post-move evaluation', () => {
    const pre = mockAnalysis([
      {
        multipv: 1,
        depth: 18,
        evalCpForUser: 50,
        mateInForUser: null,
        sanLine: ['Nf3'],
        uciLine: ['g1f3'],
      },
    ]);

    const initial = evaluateUserMoveFromPreAnalysis({
      moveNumber: 3,
      piece: 'p',
      uci: 'c2c4',
      san: 'c4',
      from: 'c2',
      to: 'c4',
      preAnalysis: pre,
    });
    expect(initial.finalized).toBe(false);

    const finalized = finalizeMoveGradeFromPostEval(initial, 42, null);
    expect(finalized.finalized).toBe(true);
    expect(finalized.grade).toBe('best');
    expect(finalized.cpLoss).toBe(8);
  });
});
