import { describe, expect, it } from 'vitest';
import { defaultScoringConfig, DEFAULT_CATEGORIES } from '../src/domain/defaults';
import {
  computeComplexity,
  emptyComplexity,
  proposalComplexity,
  rangeBomAdjustment,
  scoreFromCount,
  snapshotFrom,
  tierFor,
  validateScoringConfig,
} from '../src/domain/scoring';
import type { ComplexityInputs, Proposal, Score } from '../src/domain/types';

const cfg = defaultScoringConfig('2026-01-01T00:00:00Z');
const crit = (id: string) => cfg.criteria.find((c) => c.id === id)!;
const spares = DEFAULT_CATEGORIES.find((c) => c.id === 'spares')!;
const repairs = DEFAULT_CATEGORIES.find((c) => c.id === 'repairs')!;

function inputs(s: [number, number, number, number, number], rangeBoms: number | null = null): ComplexityInputs {
  const c = emptyComplexity();
  c.scores = { lineItems: s[0] as Score, commodity: s[1] as Score, supplier: s[2] as Score, obsolescence: s[3] as Score, otherEng: s[4] as Score };
  c.rangeBoms = rangeBoms;
  return c;
}

describe('line-item thresholds', () => {
  it.each([
    [0, 1], [49, 1], [50, 2], [100, 2], [101, 3], [750, 3], [751, 4], [1000, 4], [1001, 5], [25000, 5],
  ])('%i line items → score %i', (count, score) => {
    expect(scoreFromCount(crit('lineItems'), count)).toBe(score);
  });
  it('a recorded count overrides the manual score', () => {
    const i = inputs([1, 1, 1, 1, 1]);
    i.lineItemCount = 800;
    const r = computeComplexity(i, cfg, spares);
    expect(r.breakdown[0].score).toBe(4);
    expect(r.breakdown[0].derivedFromCount).toBe(true);
  });
});

describe('commodity thresholds', () => {
  it.each([[1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [6, 3], [7, 4], [9, 4], [10, 5], [0, 1]])('%i groups → %i', (n, s) => {
    expect(scoreFromCount(crit('commodity'), n)).toBe(s);
  });
});

describe('Range BOM adjustment', () => {
  it.each([[0, 0], [1, 0], [2, 5], [3, 5], [4, 7], [5, 7], [6, 9], [7, 9], [8, 9], [40, 9]])('%i Range BOMs → +%i', (n, pts) => {
    expect(rangeBomAdjustment(cfg, n)).toBe(pts);
  });
  it('null Range BOMs add nothing', () => expect(rangeBomAdjustment(cfg, null)).toBe(0));
  it('does not apply to Repairs by default', () => {
    const r = computeComplexity(inputs([3, 3, 3, 3, 3], 6), cfg, repairs);
    expect(r.adjustment).toBe(0);
    expect(r.adjustmentApplies).toBe(false);
  });
});

describe('weighted calculation', () => {
  it('reproduces the documented worked example (51.25 + 7 = 58.25 → 58, C3)', () => {
    const r = computeComplexity(inputs([3, 4, 2, 3, 2], 4), cfg, spares);
    expect(r.breakdown.map((b) => b.contribution)).toEqual([20, 11.25, 1.25, 17.5, 1.25]);
    expect(r.base).toBe(51.25);
    expect(r.adjustment).toBe(7);
    expect(r.final).toBe(58.25);
    expect(r.rounded).toBe(58);
    expect(r.tier?.code).toBe('C3');
  });
  it('all ones score 0 (C1) and all fives score 100 (C5)', () => {
    expect(computeComplexity(inputs([1, 1, 1, 1, 1]), cfg, spares).final).toBe(0);
    const max = computeComplexity(inputs([5, 5, 5, 5, 5]), cfg, spares);
    expect(max.final).toBe(100);
    expect(max.tier?.code).toBe('C5');
  });
  it('caps at the maximum score', () => {
    const r = computeComplexity(inputs([5, 5, 5, 5, 5], 9), cfg, spares);
    expect(r.base).toBe(100);
    expect(r.final).toBe(100);
  });
  it('can exceed the maximum when the cap is disabled', () => {
    const r = computeComplexity(inputs([5, 5, 5, 5, 5], 9), { ...cfg, capAtMax: false, tiers: cfg.tiers.map((t) => (t.code === 'C5' ? { ...t, max: 200 } : t)) }, spares);
    expect(r.final).toBe(109);
  });
  it('flags missing criteria as incomplete rather than scoring them 0 or 1', () => {
    const i = inputs([3, 3, 3, 3, 3]);
    i.scores.obsolescence = null;
    const r = computeComplexity(i, cfg, spares);
    expect(r.complete).toBe(false);
    expect(r.missing).toEqual(['obsolescence']);
    expect(r.final).toBeNull();
    expect(r.tier).toBeNull();
  });
  it('honours rounding modes while retaining the unrounded score', () => {
    const i = inputs([3, 4, 2, 3, 2], 4); // 58.25
    expect(computeComplexity(i, { ...cfg, rounding: 'ceil' }, spares).rounded).toBe(59);
    expect(computeComplexity(i, { ...cfg, rounding: 'floor' }, spares).rounded).toBe(58);
    expect(computeComplexity(i, { ...cfg, rounding: 'ceil' }, spares).final).toBe(58.25);
  });
});

describe('tier boundaries', () => {
  it.each([[0, 'C1'], [10, 'C1'], [11, 'C2'], [35, 'C2'], [36, 'C3'], [60, 'C3'], [61, 'C4'], [80, 'C4'], [81, 'C5'], [100, 'C5']])('%i → %s', (n, t) => {
    expect(tierFor(cfg, n)?.code).toBe(t);
  });
  it('10.5 rounds to 11 and lands in C2 under nearest rounding', () => {
    // lineItems 1, commodity 1, supplier 1, obsolescence 2 (8.75), otherEng 2 (1.25) = 10 → C1
    expect(computeComplexity(inputs([1, 1, 1, 2, 2]), cfg, spares).tier?.code).toBe('C1');
    // + supplier 2 (1.25) = 11.25 → 11 → C2
    expect(computeComplexity(inputs([1, 1, 2, 2, 2]), cfg, spares).tier?.code).toBe('C2');
  });
});

describe('configuration validation', () => {
  it('accepts the default configuration', () => expect(validateScoringConfig(cfg)).toEqual([]));
  it('rejects weights that do not total 100', () => {
    const bad = { ...cfg, criteria: cfg.criteria.map((c) => (c.id === 'supplier' ? { ...c, weight: 10 } : c)) };
    expect(validateScoringConfig(bad).some((i) => i.path === 'weights')).toBe(true);
  });
  it('rejects overlapping and gapped thresholds', () => {
    const li = crit('lineItems');
    const overlap = { ...li, thresholds: li.thresholds!.map((t, i) => (i === 1 ? { ...t, min: 40 } : t)) as typeof li.thresholds };
    const gap = { ...li, thresholds: li.thresholds!.map((t, i) => (i === 1 ? { ...t, min: 60 } : t)) as typeof li.thresholds };
    expect(validateScoringConfig({ ...cfg, criteria: cfg.criteria.map((c) => (c.id === 'lineItems' ? overlap : c)) }).length).toBeGreaterThan(0);
    expect(validateScoringConfig({ ...cfg, criteria: cfg.criteria.map((c) => (c.id === 'lineItems' ? gap : c)) }).some((i) => /gap/.test(i.message))).toBe(true);
  });
  it('rejects invalid tiers and Range BOM rules', () => {
    expect(validateScoringConfig({ ...cfg, tiers: cfg.tiers.map((t) => (t.code === 'C3' ? { ...t, max: 70 } : t)) }).length).toBeGreaterThan(0);
    expect(validateScoringConfig({ ...cfg, rangeBomRules: cfg.rangeBomRules.slice(1) }).some((i) => /start at 0/.test(i.message))).toBe(true);
  });
});

describe('historical integrity', () => {
  it('completed proposals report their snapshot even after weights change', () => {
    const i = inputs([3, 4, 2, 3, 2], 4);
    const snap = snapshotFrom(computeComplexity(i, cfg, spares), '2026-03-01T00:00:00Z')!;
    const p = { status: 'completed', complexity: i, complexitySnapshot: snap } as unknown as Proposal;
    const v2 = { ...cfg, version: 2, criteria: cfg.criteria.map((c) => (c.id === 'lineItems' ? { ...c, weight: 50 } : c.id === 'commodity' ? { ...c, weight: 5 } : c)) };
    const reported = proposalComplexity(p, v2, spares);
    expect(reported.basis).toBe('snapshot');
    expect(reported.final).toBe(58.25);
    expect(reported.configVersion).toBe(1);
    const active = proposalComplexity({ ...p, status: 'active' } as Proposal, v2, spares);
    expect(active.basis).toBe('live');
    expect(active.final).not.toBe(58.25);
  });
});
