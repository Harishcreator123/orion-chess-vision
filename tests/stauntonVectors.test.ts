import { describe, expect, it } from 'vitest';
import { STAUNTON_VECTORS } from '../src/components/stauntonPaths';

describe('Staunton Vector Geometry', () => {
  it('provides valid vector paths for all six chess piece symbols', () => {
    const pieces = ['p', 'n', 'b', 'r', 'q', 'k'] as const;
    for (const p of pieces) {
      const def = STAUNTON_VECTORS[p];
      expect(def).toBeDefined();
      expect(def.paths.length).toBeGreaterThan(0);
      for (const d of def.paths) {
        expect(d.trim().startsWith('M ')).toBe(true);
      }
    }
  });
});
