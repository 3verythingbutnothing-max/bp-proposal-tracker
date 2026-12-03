import { describe, expect, it } from 'vitest';
import {
  buildRows,
  completedIn,
  incomingIn,
  makePeriod,
  monthlySeries,
  previousPeriod,
  summarize,
  type AnalyticsContext,
} from '../src/domain/analytics';
import { businessDaysBetween } from '../src/domain/dates';
import { DEFAULT_CATEGORIES, DEFAULT_EMPLOYEES, DEFAULT_SETTINGS, defaultScoringConfig } from '../src/domain/defaults';
import { emptyComplexity } from '../src/domain/scoring';
import type { Proposal } from '../src/domain/types';

const ctx: AnalyticsContext = {
  config: defaultScoringConfig('2026-01-01T00:00:00Z'),
  categories: DEFAULT_CATEGORIES,
  employees: DEFAULT_EMPLOYEES,
  settings: DEFAULT_SETTINGS,
  today: '2026-11-20',
};

let n = 0;
function mk(over: Partial<Proposal>): Proposal {
  n++;
  return {
    id: `t-${n}`, bpNumber: `B&P-T-${n}`, category: 'spares', assigneeId: 'emp-emily', order: 0, status: 'completed',
    kickoffDate: '2026-11-02', planningStartDate: null, dueDate: '2026-11-10', completedDate: '2026-11-09',
    completedBy: 'emp-emily', collaboratorIds: [], partNumber: '', tagIds: [], isRefresh: false, originalId: null, rounds: [], checklist: [],
    complexity: emptyComplexity(), complexitySnapshot: null, firstPass: { status: 'accurate' }, deliveryException: null,
    notes: [], activity: [], createdAt: '', updatedAt: '', source: 'user', ...over,
  };
}

const NOV = { ...makePeriod('month', 2026, 11, ctx.today), employeeIds: [], categoryIds: [], tiers: [], refresh: 'all' as const };

describe('on-time delivery', () => {
  it('uses exception-adjusted status as the KPI and keeps the raw status', () => {
    const rows = buildRows(
      [
        mk({ dueDate: '2026-11-10', completedDate: '2026-11-10' }), // on time (same day)
        mk({ dueDate: '2026-11-10', completedDate: '2026-11-13' }), // late
        mk({ dueDate: '2026-11-10', completedDate: '2026-11-13', deliveryException: { reason: 'Planning delay', recordedAt: '', recordedBy: 'x' } }),
        mk({ dueDate: null, completedDate: '2026-11-13' }), // excluded: no due date
      ],
      ctx,
    );
    const s = summarize(completedIn(rows, NOV));
    expect(s.completed).toBe(4);
    expect(s.onTime.eligible).toBe(3);
    expect(s.onTime.missingDueDate).toBe(1);
    expect(s.onTime.onTime).toBe(2);
    expect(s.onTime.viaException).toBe(1);
    expect(s.onTime.rate).toBeCloseTo(2 / 3);
    expect(s.onTime.rawRate).toBeCloseTo(1 / 3);
  });
  it('ignores exceptions when the setting is off', () => {
    const rows = buildRows([mk({ completedDate: '2026-11-13', deliveryException: { reason: 'x', recordedAt: '', recordedBy: 'x' } })], {
      ...ctx, settings: { ...DEFAULT_SETTINGS, exceptionsAdjustOnTime: false },
    });
    expect(summarize(completedIn(rows, NOV)).onTime.rate).toBe(0);
  });
});

describe('first-pass accuracy and refreshes', () => {
  it('counts only completed proposals and keeps refreshes separate from corrections', () => {
    const rows = buildRows(
      [
        mk({}),
        mk({ firstPass: { status: 'corrections', reason: 'Pricing error' } }),
        mk({ isRefresh: true }),
        mk({ status: 'active', completedDate: null, completedBy: null, firstPass: { status: 'corrections' } }),
      ],
      ctx,
    );
    const s = summarize(completedIn(rows, NOV));
    expect(s.firstPass.eligible).toBe(3);
    expect(s.firstPass.rate).toBeCloseTo(2 / 3);
    expect(s.refreshes).toBe(1);
    expect(s.refreshRate).toBeCloseTo(1 / 3);
  });
  it('filters originals vs refreshes', () => {
    const rows = buildRows([mk({}), mk({ isRefresh: true })], ctx);
    expect(completedIn(rows, { ...NOV, refresh: 'original' }).length).toBe(1);
    expect(completedIn(rows, { ...NOV, refresh: 'refresh' }).length).toBe(1);
  });
});

describe('lead time', () => {
  it('uses kickoff for spares and planning start for repairs, never substituting', () => {
    const rows = buildRows(
      [
        mk({ kickoffDate: '2026-11-02', completedDate: '2026-11-12' }),
        mk({ category: 'repairs', kickoffDate: '2026-11-05', planningStartDate: '2026-11-03', completedDate: '2026-11-13' }),
        mk({ category: 'repairs', kickoffDate: '2026-11-05', planningStartDate: null, completedDate: '2026-11-13' }),
      ],
      ctx,
    );
    expect(rows[0].leadTime).toBe(10);
    expect(rows[1].leadTime).toBe(10);
    expect(rows[2].leadTime).toBeNull();
    expect(rows[2].leadTimeIssue).toBe('missingBaseline');
    const s = summarize(completedIn(rows, NOV));
    expect(s.lead).toEqual({ count: 2, missing: 1, avg: 10, min: 10, max: 10 });
  });
  it('supports business days (Mon–Fri, holidays excluded)', () => {
    expect(businessDaysBetween('2026-11-06', '2026-11-09')).toBe(1); // Fri → Mon
    expect(businessDaysBetween('2026-11-02', '2026-11-13')).toBe(9);
    expect(businessDaysBetween('2026-11-02', '2026-11-13', ['2026-11-11'])).toBe(8);
    const rows = buildRows([mk({ kickoffDate: '2026-11-02', completedDate: '2026-11-13' })], { ...ctx, settings: { ...DEFAULT_SETTINGS, leadTimeUnit: 'business' } });
    expect(rows[0].leadTime).toBe(9);
  });
});

describe('periods, attribution and empty data', () => {
  it('reports completed output by completion date and demand by kickoff date', () => {
    const rows = buildRows([mk({ kickoffDate: '2026-10-28', completedDate: '2026-11-04' })], ctx);
    expect(completedIn(rows, NOV).length).toBe(1);
    expect(incomingIn(rows, NOV).length).toBe(0);
  });
  it('attributes completed work to the owner at completion', () => {
    const rows = buildRows([mk({ assigneeId: 'emp-giselle', completedBy: 'emp-emily' })], ctx);
    expect(completedIn(rows, { ...NOV, employeeIds: ['emp-emily'] }).length).toBe(1);
    expect(completedIn(rows, { ...NOV, employeeIds: ['emp-giselle'] }).length).toBe(0);
  });
  it('returns null (No Data) instead of 0% for empty periods', () => {
    const s = summarize([]);
    expect(s.onTime.rate).toBeNull();
    expect(s.firstPass.rate).toBeNull();
    expect(s.lead.avg).toBeNull();
    expect(s.complexity.avg).toBeNull();
    const series = monthlySeries(buildRows([mk({})], ctx), 2026, NOV, 'onTime', ctx.today);
    expect(series[0].value).toBeNull(); // January: no eligible records
    expect(series[10].value).toBe(1); // November
    expect(series[11].future).toBe(true);
  });
  it('builds previous equivalent periods', () => {
    expect(previousPeriod(makePeriod('month', 2026, 1, ctx.today))).toMatchObject({ start: '2025-12-01', end: '2025-12-31' });
    expect(previousPeriod(makePeriod('ytd', 2026, 1, ctx.today))).toMatchObject({ start: '2025-01-01', end: '2025-11-20' });
  });
});

describe('not-tracked data', () => {
  it('leaves N/A records out of complexity and first-pass stats', async () => {
    const { complexityStats, firstPassStats } = await import('../src/domain/analytics');
    const mk = (untracked: string[], status: 'accurate' | 'corrections', complexity: { complete: boolean; final: number | null; tier: string | null; notTracked?: boolean }) =>
      ({ p: { untracked, firstPass: { status } }, complexity }) as never;
    const rows = [
      mk([], 'accurate', { complete: true, final: 2, tier: 'C2' }),
      mk([], 'corrections', { complete: false, final: null, tier: null }),
      mk(['complexity', 'firstPass'], 'accurate', { complete: false, final: null, tier: null, notTracked: true }),
    ];
    const cs = complexityStats(rows);
    expect(cs).toMatchObject({ assessed: 1, incomplete: 1, notTracked: 1 });
    const fp = firstPassStats(rows);
    expect(fp).toMatchObject({ eligible: 2, accurate: 1, notTracked: 1, rate: 0.5 });
  });
});
