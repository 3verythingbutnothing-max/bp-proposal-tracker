import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { completedIn, summarize } from '../src/domain/analytics';
import { todayISO } from '../src/domain/dates';
import { REFRESH_TAG_ID } from '../src/domain/defaults';
import { store } from '../src/state/store';

const today = todayISO();
const ALL = { start: '2000-01-01', end: '2999-12-31', employeeIds: [], categoryIds: [], tiers: [], refresh: 'all' as const };

beforeEach(async () => {
  await store.init(new MemoryRepository());
  await store.resetDemo();
});

describe('single source of truth workflows', () => {
  it('a proposal created once appears in the bucket, the category tracker and active workload', () => {
    const id = store.createProposal({ bpNumber: 'B&P-T-0001', category: 'repairs', assigneeId: 'emp-jay', dueDate: today });
    const rows = store.rows(today);
    const row = rows.find((r) => r.p.id === id)!;
    expect(row.p.status).toBe('active');
    expect(rows.filter((r) => r.p.category === 'repairs').some((r) => r.p.id === id)).toBe(true);
    const bucket = rows.filter((r) => r.p.assigneeId === 'emp-jay' && r.p.status === 'active');
    expect(bucket.some((r) => r.p.id === id)).toBe(true);
    expect(row.complexity.complete).toBe(false); // scores can be completed later
    expect(row.p.activity[0].type).toBe('created');
  });

  it('dragging to another bucket reassigns ownership and logs it; reordering persists positions', () => {
    const id = store.createProposal({ bpNumber: 'B&P-T-0002', category: 'spares', assigneeId: 'emp-emily' });
    store.moveProposal(id, 'emp-giselle', 0);
    const p = store.get(id)!;
    expect(p.assigneeId).toBe('emp-giselle');
    expect(p.order).toBe(0);
    expect(p.activity.some((a) => a.type === 'assigned')).toBe(true);
    const giselle = store.data.proposals.filter((x) => x.assigneeId === 'emp-giselle' && x.status === 'active').map((x) => x.order).sort((a, b) => a - b);
    expect(giselle).toEqual(giselle.map((_, i) => i)); // contiguous 0..n-1
  });

  it('completing captures completion date, owner and a frozen complexity snapshot; analytics update; reopen reverses', () => {
    const before = summarize(completedIn(store.rows(today), ALL)).completed;
    const id = store.createProposal({ bpNumber: 'B&P-T-0003', category: 'spares', assigneeId: 'emp-emily', dueDate: today });
    store.updateProposal(id, { complexity: { lineItemCount: 200, commodityGroupCount: 8, rangeBoms: 4, scores: { lineItems: 3, commodity: 4, supplier: 2, obsolescence: 3, otherEng: 2 } } });
    store.completeProposal(id);
    let p = store.get(id)!;
    expect(p.status).toBe('completed');
    expect(p.completedDate).toBe(today);
    expect(p.completedBy).toBe('emp-emily');
    expect(p.complexitySnapshot?.final).toBe(58.25);
    expect(p.complexitySnapshot?.tier).toBe('C3');
    expect(summarize(completedIn(store.rows(today), ALL)).completed).toBe(before + 1);

    store.reopenProposal(id);
    p = store.get(id)!;
    expect(p.status).toBe('active');
    expect(p.completedDate).toBeNull();
    expect(p.complexitySnapshot).toBeNull();
    expect(p.activity.map((a) => a.type)).toEqual(expect.arrayContaining(['completed', 'reopened']));
    expect(summarize(completedIn(store.rows(today), ALL)).completed).toBe(before);
  });

  it('undo restores the previous state', () => {
    const id = store.createProposal({ bpNumber: 'B&P-T-0004', category: 'spares', assigneeId: 'emp-emily' });
    store.completeProposal(id);
    expect(store.get(id)!.status).toBe('completed');
    store.undo();
    expect(store.get(id)!.status).toBe('active');
    store.undo();
    expect(store.get(id)).toBeUndefined();
  });

  it('keeps the Refresh tag and the refresh designation in sync both ways', () => {
    const id = store.createProposal({ bpNumber: 'B&P-T-0005', category: 'spares', assigneeId: 'emp-emily' });
    store.updateProposal(id, { isRefresh: true });
    expect(store.get(id)!.tagIds).toContain(REFRESH_TAG_ID);
    store.updateProposal(id, { tagIds: [] });
    expect(store.get(id)!.isRefresh).toBe(false);
    store.updateProposal(id, { tagIds: [REFRESH_TAG_ID, 'tag-hot'] });
    expect(store.get(id)!.isRefresh).toBe(true);
  });

  it('creating a refresh preserves the original and links a new record with the same B&P', () => {
    const original = store.data.proposals.find((p) => p.status === 'completed' && !p.isRefresh)!;
    const snapshotBefore = JSON.stringify(original.complexitySnapshot);
    const id = store.createRefresh(original.id, { assigneeId: 'emp-giselle', kickoffDate: today, dueDate: null })!;
    const r = store.get(id)!;
    expect(r.id).not.toBe(original.id);
    expect(r.bpNumber).toBe(original.bpNumber);
    expect(r.isRefresh).toBe(true);
    expect(r.originalId).toBe(original.id);
    expect(r.status).toBe('active');
    const o = store.get(original.id)!;
    expect(o.status).toBe('completed');
    expect(JSON.stringify(o.complexitySnapshot)).toBe(snapshotBefore);
  });

  it('a delivery exception changes adjusted but not raw on-time status', () => {
    const late = store.data.proposals.find((p) => p.status === 'completed' && p.dueDate && p.completedDate! > p.dueDate && !p.deliveryException)!;
    let row = store.rows(today).find((r) => r.p.id === late.id)!;
    expect(row.onTimeAdjusted).toBe(false);
    store.setException(late.id, { reason: 'Planning delay' });
    row = store.rows(today).find((r) => r.p.id === late.id)!;
    expect(row.onTimeRaw).toBe(false);
    expect(row.onTimeAdjusted).toBe(true);
    expect(store.get(late.id)!.deliveryException?.recordedBy).toBeTruthy();
  });

  it('refuses invalid scoring configurations and versions valid ones without rewriting history', () => {
    const cfg = structuredClone(store.activeConfig);
    cfg.criteria[0].weight = 50; // totals 110
    expect(store.activateScoring(cfg, 'bad').ok).toBe(false);
    expect(store.activeConfig.version).toBe(1);

    const completed = store.data.proposals.find((p) => p.complexitySnapshot)!;
    const frozen = completed.complexitySnapshot!.final;
    const good = structuredClone(store.activeConfig);
    good.criteria[0].weight = 30; // line items 30
    good.criteria[1].weight = 25; // commodity 25
    const res = store.activateScoring(good, 'rebalanced');
    expect(res.ok).toBe(true);
    expect(store.activeConfig.version).toBe(2);
    const row = store.rows(today).find((r) => r.p.id === completed.id)!;
    expect(row.complexity.basis).toBe('snapshot');
    expect(row.complexity.final).toBe(frozen);
    expect(row.complexity.configVersion).toBe(1);

    const n = store.recalculateAllCompleted();
    expect(n).toBeGreaterThan(0);
    expect(store.get(completed.id)!.complexitySnapshot!.configVersion).toBe(2);
  });

  it('archiving an employee keeps their completed work in analytics', () => {
    const before = completedIn(store.rows(today), { ...ALL, employeeIds: ['emp-jay'] }).length;
    store.updateEmployee('emp-jay', { active: false });
    expect(completedIn(store.rows(today), { ...ALL, employeeIds: ['emp-jay'] }).length).toBe(before);
  });

  it('colour changes propagate from the single employee record', () => {
    store.updateEmployee('emp-giselle', { color: '#8A4FBF' });
    expect(store.data.employees.find((e) => e.id === 'emp-giselle')!.color).toBe('#8A4FBF');
  });
});
