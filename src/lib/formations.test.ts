import { describe, it, expect } from 'vitest';
import { ALL_FORMATIONS, FORMATIONS, isTwinFormation, twinFieldOf } from './formations';

describe('formations', () => {
  it('gives a twin formation seven slots on each of two fields, one keeper each', () => {
    const slots = FORMATIONS['Twin 2-3-1'];
    expect(slots).toHaveLength(14);
    expect(new Set(slots.map(s => s.id)).size).toBe(14);
    for (const field of ['A', 'B'] as const) {
      const own = slots.filter(s => twinFieldOf(s.id) === field);
      expect(own).toHaveLength(7);
      expect(own.filter(s => s.position === 'GK')).toHaveLength(1);
    }
  });

  it('keeps twin formations out of the tactic list', () => {
    expect(isTwinFormation('Twin 3-2-1')).toBe(true);
    expect(isTwinFormation('3-2-1')).toBe(false);
    expect(ALL_FORMATIONS.some(isTwinFormation)).toBe(false);
    expect(ALL_FORMATIONS).toContain('2-1-2-1');
  });
});
