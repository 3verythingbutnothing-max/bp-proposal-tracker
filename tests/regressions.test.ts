import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { buildRows, makePeriod, monthlySeries, previousPeriod } from '../src/domain/analytics';
import { todayISO } from '../src/domain/dates';
import { DEFAULT_CATEGORIES, DEFAULT_EMPLOYEES, DEFAULT_SETTINGS, DEFAULT_TAGS, defaultScoringConfig } from '../src/domain/defaults';
import { autoMap, buildCandidates } from '../src/domain/importer';
import { computeComplexity, emptyComplexity } from '../src/domain/scoring';
import type { Proposal } from '../src/domain/types';
import { store } from '../src/state/store';

const cfg = defaultScoringConfig('2026-01-01T00:00:00Z');
const today = todayISO();

beforeEach(async () => {
  await store.init(new MemoryRepository());
  await store.resetDemo();
});

describe('QA regressions', () => {
  it('undo reverts only the undone action, keeping unrelated later changes', () => {
    const a = store.createProposal({ bpNumber: 'B&P-R-1', category: 'spares', assigneeId: 'emp-emily' });
    const b = store.data.proposals.find((p) => p.notes.length > 0 && p.id !== a)!;
    store.updateProposal(a, { partNumber: 'EDITED' });
    store.togglePin(b.id, b.notes[0].id); // not an undoable action
    const pinned = store.get(b.id)!.notes[0].pinned;
    store.undo();
    expect(store.get(a)!.partNumber).toBe('');
    expect(store.get(b.id)!.notes[0].pinned).toBe(pinned);
  });

  it('recalculating completed proposals is idempotent', () => {
    const next = structuredClone(store.activeConfig);
    next.criteria[0].weight = 30;
    next.criteria[1].weight = 25;
    store.activateScoring(next, 'v2');
    expect(store.recalculateAllCompleted()).toBeGreaterThan(0);
    expect(store.recalculateAllCompleted()).toBe(0);
  });

  it('reopening clears the delivery exception tied to the earlier completion', () => {
    const p = store.data.proposals.find((x) => x.status === 'completed' && x.deliveryException)!;
    store.reopenProposal(p.id);
    expect(store.get(p.id)!.deliveryException).toBeNull();
    expect(store.get(p.id)!.activity.some((a) => a.summary.includes('exception cleared'))).toBe(true);
  });

  it('keeps every fully scored proposal in a tier when the cap is disabled', () => {
    const i = emptyComplexity();
    i.scores = { lineItems: 5, commodity: 5, supplier: 5, obsolescence: 5, otherEng: 5 };
    i.rangeBoms = 8;
    const r = computeComplexity(i, { ...cfg, capAtMax: false }, DEFAULT_CATEGORIES[0]);
    expect(r.final).toBe(109);
    expect(r.tier?.code).toBe('C5');
  });
});

describe('import regressions', () => {
  const base = { employees: DEFAULT_EMPLOYEES, categories: DEFAULT_CATEGORIES, tags: DEFAULT_TAGS, config: cfg, actor: 't', makeId: (() => { let n = 0; return () => `x${++n}`; })(), now: '2026-12-01T00:00:00Z', defaultCategory: 'spares' as const };
  const header = ['B&P Number', 'Assigned To', 'Kickoff Date', 'Tags', 'Notes'];
  it('a repeated B&P without kickoff dates is not treated as a duplicate', () => {
    const existing = [{ id: 'e', bpNumber: 'B&P-Z-3', kickoffDate: null } as unknown as Proposal];
    const [c] = buildCandidates({ ...base, rows: [['B&P-Z-3', 'Emily', '', '', 'refresh pricing']], mapping: autoMap(header), existing });
    expect(c.duplicateOf).toBeNull();
    expect(c.include).toBe(true);
  });
  it('duplicate rows inside one file are excluded by default', () => {
    const row = ['B&P-Z-2', 'Emily', '2026-11-02', '', ''];
    const cs = buildCandidates({ ...base, rows: [row, [...row]], mapping: autoMap(header), existing: [] });
    expect(cs.map((c) => c.include)).toEqual([true, false]);
  });
  it('a Refresh tag in the file sets the refresh designation', () => {
    const [c] = buildCandidates({ ...base, rows: [['B&P-Z-4', 'Emily', '2026-11-02', 'Refresh;Hot', '']], mapping: autoMap(header), existing: [] });
    expect(c.proposal.isRefresh).toBe(true);
    store.importProposals([c.proposal]);
    const saved = store.data.proposals.find((p) => p.bpNumber === 'B&P-Z-4')!;
    expect(saved.isRefresh).toBe(true);
    expect(saved.tagIds).toEqual(expect.arrayContaining(['tag-refresh', 'tag-hot']));
  });
});

describe('period regressions', () => {
  it('a month in progress compares against the same days of the previous month', () => {
    const dec = { ...makePeriod('month', 2026, 12, '2026-12-02'), end: '2026-12-02' };
    expect(previousPeriod(dec)).toMatchObject({ start: '2026-11-01', end: '2026-11-02' });
    const mar = { ...makePeriod('month', 2026, 3, '2026-03-31'), end: '2026-03-31' };
    expect(previousPeriod(mar)).toMatchObject({ start: '2026-02-01', end: '2026-02-28' });
  });
  it('months before the dataset begins are No Data, not zero', () => {
    const p = { id: 'a', bpNumber: 'B', category: 'spares', assigneeId: 'emp-emily', order: 0, status: 'completed', kickoffDate: '2026-05-04', planningStartDate: null, dueDate: '2026-05-20', completedDate: '2026-05-18', completedBy: 'emp-emily', partNumber: '', tagIds: [], isRefresh: false, originalId: null, collaboratorIds: [], rounds: [], checklist: [], complexity: emptyComplexity(), complexitySnapshot: null, firstPass: { status: 'accurate' }, deliveryException: null, notes: [], activity: [], createdAt: '', updatedAt: '', source: 'user' } as Proposal;
    const rows = buildRows([p], { config: cfg, categories: DEFAULT_CATEGORIES, employees: DEFAULT_EMPLOYEES, settings: DEFAULT_SETTINGS, today: '2026-11-20' });
    const s = monthlySeries(rows, 2026, { employeeIds: [], categoryIds: [], tiers: [], refresh: 'all' }, 'completed', '2026-11-20');
    expect(s[0].value).toBeNull();
    expect(s[4].value).toBe(1);
    expect(s[6].value).toBe(0);
  });
});

void today;
