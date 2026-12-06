import { describe, expect, it } from 'vitest';
import {
  formatEvalLabel,
  parseBestMoveLine,
  parseUciInfoLine,
} from '../src/engine/uciParser';

describe('Stockfish UCI Parser', () => {
  it('parses multipv info lines with centipawn and mate scores', () => {
    const line =
      'info depth 22 seldepth 31 multipv 1 score cp 145 nodes 123456 nps 540000 time 1840 pv e2e4 c7c5 g1f3';
    const parsed = parseUciInfoLine(line);
    expect(parsed).toEqual({
      multipv: 1,
      depth: 22,
      seldepth: 31,
      scoreCp: 145,
      mateIn: null,
      nodes: 123456,
      nps: 540000,
      timeMs: 1840,
      pv: ['e2e4', 'c7c5', 'g1f3'],
    });

    const mateLine = 'info depth 18 multipv 2 score mate -3 pv d1h5 g7g6';
    const parsedMate = parseUciInfoLine(mateLine);
    expect(parsedMate?.mateIn).toBe(-3);
    expect(parsedMate?.scoreCp).toBeNull();
  });

  it('parses bestmove lines and formats eval labels cleanly', () => {
    expect(parseBestMoveLine('bestmove g1f3 ponder b8c6')).toEqual({
      bestMove: 'g1f3',
      ponder: 'b8c6',
    });
    expect(formatEvalLabel(145, null)).toBe('+1.45');
    expect(formatEvalLabel(-80, null)).toBe('-0.80');
    expect(formatEvalLabel(null, 3)).toBe('+M3');
    expect(formatEvalLabel(null, -2)).toBe('-M2');
  });
});
