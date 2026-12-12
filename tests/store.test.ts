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
    const row = rows.find((r) => r.key === id)!;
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

  it('adding a refresh reuses the same card and archives the finished round', () => {
    const original = store.data.proposals.find((p) => p.status === 'completed' && p.rounds.length === 0 && p.complexitySnapshot)!;
    const snapshotBefore = JSON.stringify(original.complexitySnapshot);
    const count = store.data.proposals.length;
    const ok = store.addRefresh(original.id, { requestedDate: today, dueDate: '2099-01-15', partNumber: 'NEW-123' });
    expect(ok).toBe(true);
    expect(store.data.proposals.length).toBe(count); // no new card
    const r = store.get(original.id)!;
    expect(r.status).toBe('active');
    expect(r.isRefresh).toBe(true);
    expect(r.tagIds).toContain('tag-refresh');
    expect(r.kickoffDate).toBe(today);
    expect(r.dueDate).toBe('2099-01-15');
    expect(r.partNumber).toBe('NEW-123');
    expect(r.rounds).toHaveLength(1);
    expect(JSON.stringify(r.rounds[0].complexitySnapshot)).toBe(snapshotBefore);
    expect(r.rounds[0].completedDate).toBe(original.completedDate);
    expect(r.activity.some((a) => a.type === 'partNumber' && a.summary.includes('NEW-123'))).toBe(true);
    // The archived round still counts as a completed proposal in analytics.
    const rows = store.rows(today).filter((x) => x.p.id === original.id);
    expect(rows).toHaveLength(2);
    expect(rows[0].historical).toBe(true);
    expect(rows[0].p.status).toBe('completed');
    store.undo();
    expect(store.get(original.id)!.status).toBe('completed');
    expect(store.get(original.id)!.rounds).toHaveLength(0);
  });

  it('logs part number changes in the activity', () => {
    const p = store.data.proposals.find((x) => x.status === 'active')!;
    store.updateProposal(p.id, { partNumber: 'PN-CHANGED-1' });
    const last = store.get(p.id)!.activity.at(-1)!;
    expect(last.type).toBe('partNumber');
    expect(last.summary).toContain('PN-CHANGED-1');
  });

  it('miscellaneous action items share buckets with proposals and support checklists', () => {
    const id = store.createTask({ title: 'Build B&P Proposal Tracker', assigneeId: 'emp-jay' });
    const items = store.boardItems('emp-jay');
    expect(items.at(-1)!.item.id).toBe(id);
    store.moveItem(id, 'emp-jay', 0);
    expect(store.boardItems('emp-jay')[0].item.id).toBe(id);
    store.addChecklistItem(id, 'Draft layout');
    const ck = store.getTask(id)!.checklist[0];
    store.toggleChecklistItem(id, ck.id);
    expect(store.getTask(id)!.checklist[0].done).toBe(true);
    store.moveItem(id, 'emp-emily', 1);
    expect(store.getTask(id)!.assigneeId).toBe('emp-emily');
    store.completeTask(id);
    expect(store.getTask(id)!.status).toBe('completed');
    // Never part of proposal analytics.
    expect(store.rows(today).some((r) => r.p.id === id)).toBe(false);
  });

  it('collaborators share credit and the owner is never a collaborator', () => {
    const p = store.data.proposals.find((x) => x.status === 'active' && x.collaboratorIds.length === 0)!;
    store.updateProposal(p.id, { collaboratorIds: [p.assigneeId, 'emp-giselle', 'emp-jay'].filter((x, i, a) => a.indexOf(x) === i) });
    const saved = store.get(p.id)!;
    expect(saved.collaboratorIds).not.toContain(saved.assigneeId);
    store.completeProposal(p.id);
    const row = store.rows(today).find((r) => r.key === p.id)!;
    expect(row.shared).toBe(true);
    expect(row.creditIds).toContain(saved.assigneeId);
    for (const c of saved.collaboratorIds) expect(row.creditIds).toContain(c);
  });

  it('a delivery exception changes adjusted but not raw on-time status', () => {
    const late = store.data.proposals.find((p) => p.status === 'completed' && p.dueDate && p.completedDate! > p.dueDate && !p.deliveryException)!;
    let row = store.rows(today).find((r) => r.key === late.id)!;
    expect(row.onTimeAdjusted).toBe(false);
    store.setException(late.id, { reason: 'Planning delay' });
    row = store.rows(today).find((r) => r.key === late.id)!;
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
    const row = store.rows(today).find((r) => r.key === completed.id)!;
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

describe('custom tracker columns', () => {
  it('adds, edits, fills, removes and restores a column', () => {
    const id = store.addCustomColumn({ name: '  Customer ', type: 'select', options: ['Navy', ' Army ', 'Navy', ''], categories: ['spares'] });
    const col = store.customColumns.find((c) => c.id === id)!;
    expect(col.name).toBe('Customer');
    expect(col.options).toEqual(['Navy', 'Army']);
    expect(col.categories).toEqual(['spares']);

    const p = store.data.proposals.find((x) => x.category === 'spares')!;
    store.setCustomValue(p.id, id, 'Army');
    expect(store.get(p.id)!.custom?.[id]).toBe('Army');
    expect(store.get(p.id)!.activity.at(-1)?.summary).toBe('Customer set to Army');
    store.undo();
    expect(store.get(p.id)!.custom?.[id]).toBeUndefined();
    store.setCustomValue(p.id, id, 'Navy');

    store.updateCustomColumn(id, { name: 'End customer', options: ['Navy', 'Air Force'] });
    expect(store.customColumns[0].name).toBe('End customer');
    expect(store.customColumns[0].options).toEqual(['Navy', 'Air Force']);

    const removed = store.removeCustomColumn(id)!;
    expect(store.customColumns).toHaveLength(0);
    // Values are kept so restoring brings them back.
    expect(store.get(p.id)!.custom?.[id]).toBe('Navy');
    store.restoreCustomColumn(removed.column, removed.index);
    expect(store.customColumns.map((c) => c.id)).toEqual([id]);
  });

  it('clears empty values and ignores unknown columns', () => {
    const id = store.addCustomColumn({ name: 'Value', type: 'number' });
    const p = store.data.proposals[0];
    store.setCustomValue(p.id, id, 42);
    expect(store.get(p.id)!.custom?.[id]).toBe(42);
    store.setCustomValue(p.id, id, '');
    expect(store.get(p.id)!.custom?.[id]).toBeUndefined();
    const before = store.get(p.id);
    store.setCustomValue(p.id, 'col-missing', 'x');
    expect(store.get(p.id)).toBe(before);
  });

  it('reorders columns and loads older settings without the field', async () => {
    const a = store.addCustomColumn({ name: 'A', type: 'text' });
    const b = store.addCustomColumn({ name: 'B', type: 'date' });
    store.moveCustomColumn(b, -1);
    expect(store.customColumns.map((c) => c.id)).toEqual([b, a]);
    const { normalizeData } = await import('../src/domain/normalize');
    const old = { ...store.data, settings: { ...store.data.settings, customColumns: undefined as never } };
    expect(normalizeData(old).settings.customColumns).toEqual([]);
  });
});

describe('not-tracked fields', () => {
  it('scoring or setting first-pass makes a field tracked again; N/A can be set by hand', () => {
    const p = store.data.proposals.find((x) => x.status === 'completed')!;
    store.updateProposal(p.id, { untracked: ['complexity', 'rangeBoms', 'firstPass'] });
    expect(store.rows(today).find((r) => r.key === p.id)!.complexity.notTracked).toBe(true);
    store.setFirstPass(p.id, { status: 'accurate' });
    expect(store.get(p.id)!.untracked).toEqual(['complexity', 'rangeBoms']);
    const c = structuredClone(store.get(p.id)!.complexity);
    c.scores.lineItems = 3;
    store.updateProposal(p.id, { complexity: c });
    expect(store.get(p.id)!.untracked).toEqual(['rangeBoms']);
    store.setTracked(p.id, 'firstPass', false);
    expect(store.get(p.id)!.untracked).toEqual(['rangeBoms', 'firstPass']);
    expect(store.get(p.id)!.activity.at(-1)?.summary).toContain('First-pass accuracy marked N/A');
  });
});

describe('update notes', () => {
  it('starts with v0.2 and v0.1 and adds, edits, removes and restores notes', async () => {
    expect(store.updateNotes.map((n) => n.version)).toEqual(['v0.2', 'v0.1']);
    expect(store.updateNotes[1].body).toContain('IPT Proposal Hub');
    const id = store.saveUpdateNote({ version: ' v0.3 ', date: today, title: '', body: ' - Change ' });
    expect(store.updateNotes[0]).toMatchObject({ id, version: 'v0.3', body: '- Change' });
    store.saveUpdateNote({ ...store.updateNotes[0], body: 'Edited' });
    expect(store.updateNotes).toHaveLength(3);
    expect(store.updateNotes[0].body).toBe('Edited');
    const gone = store.removeUpdateNote(id)!;
    expect(store.updateNotes).toHaveLength(2);
    store.restoreUpdateNote(gone);
    // Notes describe the app, so resetting sample data or restoring an older backup keeps them.
    await store.resetDemo();
    expect(store.updateNotes.map((n) => n.id)).toContain(id);
    store.replaceAll({ ...store.data, settings: { ...store.data.settings, updateNotes: undefined as never } });
    expect(store.updateNotes.map((n) => n.id)).toContain(id);
  });
});
