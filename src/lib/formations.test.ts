import { describe, it, expect } from 'vitest';
import { ALL_FORMATIONS, formationSlots, isTwinFormation, twinFieldOf, twinFormations, twinName } from './formations';

describe('twin formations', () => {
  it('gives each field its own 7v7 formation, one keeper each', () => {
    const slots = formationSlots('Twin 2-3-1/3-1-2')!;
    expect(slots).toHaveLength(14);
    expect(new Set(slots.map(s => s.id)).size).toBe(14);
    const a = slots.filter(s => twinFieldOf(s.id) === 'A');
    const b = slots.filter(s => twinFieldOf(s.id) === 'B');
    expect(a.map(s => s.position)).toEqual(formationSlots('2-3-1')!.map(s => s.position));
    expect(b.map(s => s.position)).toEqual(formationSlots('3-1-2')!.map(s => s.position));
    expect(a.filter(s => s.position === 'GK')).toHaveLength(1);
  });

  it('reads the short form as the same formation on both fields', () => {
    expect(twinFormations('Twin 3-2-1')).toEqual({ A: '3-2-1', B: '3-2-1' });
    expect(twinName('3-2-1', '3-2-1')).toBe('Twin 3-2-1');
    expect(twinName('3-2-1', '2-2-2')).toBe('Twin 3-2-1/2-2-2');
    expect(twinFormations(twinName('2-1-2-1', '2-3-1'))).toEqual({ A: '2-1-2-1', B: '2-3-1' });
  });

  it('rejects anything but two 7v7 formations', () => {
    expect(twinFormations('Twin 4-4-2')).toBeNull();
    expect(twinFormations('Twin 2-3-1/4-4-2')).toBeNull();
    expect(twinFormations('2-3-1')).toBeNull();
    expect(formationSlots('Twin 4-4-2')).toBeUndefined();
  });

  it('keeps twin formations out of the tactic list', () => {
    expect(isTwinFormation('Twin 3-2-1')).toBe(true);
    expect(ALL_FORMATIONS.some(isTwinFormation)).toBe(false);
    expect(ALL_FORMATIONS).toContain('2-1-2-1');
  });
});
