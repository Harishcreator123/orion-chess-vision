import { describe, expect, it } from 'vitest';
import {
  explainBestMovePurpose,
  scanTacticalThreats,
} from '../src/engine/tacticalAnalyzer';

describe('Tactical Threat & Pin Scanner', () => {
  it('detects absolute pin against the King and relative pin against Queen', () => {
    // White King e1, White Knight e4 pinned by Black Rook e8; White Bishop c3 pinned to Queen d2 by Black Bishop b4
    const fen = '4r1k1/8/8/8/4N3/2B5/3Q4/1b2K3 w - - 0 1';
    // Wait: let's place Black Bishop on a5 pinning c3 to e1? Actually b4->c3->d2 is a clean diagonal!
    // Let's put Black Bishop on b4, White Bishop on c3, White Queen on d2, Black Rook on e8, White Knight on e4, White King on e1.
    const testFen = '4r1k1/8/8/8/1b2N3/2B5/3Q4/4K3 w - - 0 1';
    const scan = scanTacticalThreats(testFen, 'w');

    const absPin = scan.pins.find((p) => p.kind === 'absolute');
    expect(absPin).toBeDefined();
    expect(absPin?.pinnedSquare).toBe('e4');
    expect(absPin?.pinnerSquare).toBe('e8');
    expect(absPin?.targetSquare).toBe('e1');

    const relPin = scan.pins.find((p) => p.kind === 'relative');
    expect(relPin).toBeDefined();
    expect(relPin?.pinnedSquare).toBe('c3');
    expect(relPin?.pinnerSquare).toBe('b4');
    expect(relPin?.targetSquare).toBe('d2');
  });

  it('detects knight fork attacking King and Rook simultaneously', () => {
    // Black Knight on c2 forks White King e1 and White Rook a1
    const fen = '4k3/8/8/8/8/8/2n5/R3K3 w - - 0 1';
    const scan = scanTacticalThreats(fen, 'w');

    expect(scan.forks.length).toBeGreaterThanOrEqual(1);
    const fork = scan.forks[0];
    expect(fork.forkerSquare).toBe('c2');
    const targetSquares = fork.targets.map((t) => t.square).sort();
    expect(targetSquares).toEqual(['a1', 'e1']);
    expect(scan.inCheck).toBe(true);
  });

  it('detects active discovered attack triggered by opponent moving a blocker piece', () => {
    // Before move: Black Rook on a8, Black Knight on a5 blocking file to White Queen on a1
    const prevFen = 'r3k3/8/8/n7/8/8/8/Q3K3 b - - 0 1';
    // Black plays Na5-c4, unmasking Ra8 onto Qa1!
    const currFen = 'r3k3/8/8/8/2n5/8/8/Q3K3 w - - 1 2';

    const scan = scanTacticalThreats(currFen, 'w', {
      prevFen,
      lastMove: { from: 'a5', to: 'c4', color: 'b', piece: 'n' },
    });

    const activeDisc = scan.discoveredThreats.find(
      (d) => d.kind === 'active_discovered'
    );
    expect(activeDisc).toBeDefined();
    expect(activeDisc?.sliderSquare).toBe('a8');
    expect(activeDisc?.targetSquare).toBe('a1');
  });

  it('explains tactical purpose of best moves accurately', () => {
    // Back-rank checkmate Ra1-a8#
    const mateFen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
    const exp = explainBestMovePurpose(mateFen, 'a1a8', 'w', null, 1);
    expect(exp).not.toBeNull();
    expect(exp?.san).toBe('Ra8#');
    expect(exp?.purposes[0]).toContain('checkmate');
  });

  it('highlights all active enemy attack arrows (uncapped) and flags attacked/hanging/pinned danger squares', () => {
    // Multiple simultaneous threats against White:
    // - Black Queen on d5 attacks d2 (pinned to King d1?), a2 pawn, g2 pawn, h5 knight
    // - Black Rook on e8 attacks e4 knight (pinned to King e1)
    // - Black Knight on c3 attacks a2, b1, d1 (check), e2 (king-zone), e4, d5
    // Let's craft a clean legal FEN with 5+ distinct attacks & pins:
    // Black Re8 pins White Ne4 -> Ke1; Black Bb4 pins White Nc3 -> Qd2; Black Qh4 attacks f2 & h2 & e4; Black Nf3? Wait: White King e1 cannot be in check from multiple illegal moves unless valid.
    // Valid FEN: White Ke1, Qd2, Re1? No, Re8 pins Ne4 to Ke1; Bb4 pins Nc3 to Qd2; Qg6 attacks g2 (king-zone/pawn) and c2; Nb3 attacks a1 and c1 (king-zone) and d2; a6 pawn attacks b5 White bishop.
    const fen = '4r1k1/8/6q1/1B6/1b2N3/1nN5/3Q1PPP/R3K2R w KQ - 0 1';
    const scan = scanTacticalThreats(fen, 'w');

    // Should capture EVERY direct attack (b5, c3, d2, e4, a1, f2/g2 etc.) without a 4-item slice cap
    expect(scan.directAttacks.length).toBeGreaterThanOrEqual(4);
    expect(scan.enemyAttackArrows.length).toBeGreaterThanOrEqual(5);

    const arrowPairs = scan.enemyAttackArrows.map((a) => `${a.from}->${a.to}`);
    expect(arrowPairs).toContain('e8->e4'); // pin attack on Ne4
    expect(arrowPairs).toContain('b4->c3'); // pin attack on Nc3
    expect(arrowPairs).toContain('b3->d2'); // knight attack on Qd2
    expect(arrowPairs).toContain('b3->a1'); // knight attack on Ra1
    expect(arrowPairs).toContain('g6->g2'); // queen attack on g2 pawn

    const dangerMap = new Map(scan.dangerSquares.map((d) => [d.square, d]));
    expect(dangerMap.get('e4')?.isPinned).toBe(true);
    expect(dangerMap.get('e4')?.pinKind).toBe('absolute');
    expect(dangerMap.get('c3')?.isPinned).toBe(true);
    expect(dangerMap.get('c3')?.pinKind).toBe('relative');
    expect(dangerMap.get('a1')?.isAttacked).toBe(true);
    expect(dangerMap.get('d2')?.isAttacked).toBe(true);
    expect(scan.incomingVectors.length).toBeGreaterThanOrEqual(5);
  });
});
