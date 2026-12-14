import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { customKey, EMPTY_LAYOUT, isStandardLayout, LTA_TRACKER, moveColumn, placeColumn, proposalColumns, resolveColumns, setColumnLabel, setColumnVisible, trackerSpecs } from '../src/domain/columns';
import { todayISO } from '../src/domain/dates';
import { DEFAULT_CATEGORIES, DEFAULT_EMPLOYEES, DEFAULT_SETTINGS } from '../src/domain/defaults';
import { defaultLtaGoal, describeTarget, evenShare, goalStatus, goalTarget, isIndividual, LTA_GOAL_ID, ltaGoalOf, parseTarget, personTarget, withTarget } from '../src/domain/goals';
import { autoMap, guessCategory, templateHeaders } from '../src/domain/importer';
import { normalizeSettings } from '../src/domain/normalize';
import type { Goal, Settings } from '../src/domain/types';
import { store } from '../src/state/store';

const spares = DEFAULT_CATEGORIES.find((c) => c.id === 'spares')!;
const repairs = DEFAULT_CATEGORIES.find((c) => c.id === 'repairs')!;
const specs = trackerSpecs('spares', spares, []);
const keys = (layout = EMPTY_LAYOUT) => resolveColumns(specs, layout).map((c) => c.key);

describe('tracker columns', () => {
  it('follow the proposal type: planning start and Range BOMs only where they apply', () => {
    expect(proposalColumns(repairs).some((c) => c.key === 'planningStart')).toBe(true);
    expect(proposalColumns(spares).some((c) => c.key === 'planningStart')).toBe(false);
    expect(proposalColumns({ ...spares, rangeBomsApply: false, criteria: ['supplier'] }).map((c) => c.key)).not.toContain('rangeBoms');
  });

  it('keep the B&P number first and visible whatever the layout says', () => {
    const cols = resolveColumns(specs, { order: ['due', 'bpNumber'], hidden: ['bpNumber'], shown: [], labels: {} });
    expect(cols[0]).toMatchObject({ key: 'bpNumber', visible: true });
    expect(placeColumn(EMPTY_LAYOUT, resolveColumns(specs), 'bpNumber', 'due', 'after')).toBe(EMPTY_LAYOUT);
    // Dropping on the fixed column puts it right after.
    expect(keys(placeColumn(EMPTY_LAYOUT, resolveColumns(specs), 'due', 'bpNumber', 'before')).slice(0, 2)).toEqual(['bpNumber', 'due']);
  });

  it('rename, hide, show and move without losing columns', () => {
    const cols = resolveColumns(specs);
    const due = cols.find((c) => c.key === 'due')!;
    const status = cols.find((c) => c.key === 'status')!;
    let layout = setColumnLabel(EMPTY_LAYOUT, due, '  Customer Due ');
    layout = setColumnVisible(setColumnVisible(layout, due, false), status, true);
    layout = moveColumn(layout, resolveColumns(specs, layout), 'part', -1, false);
    const out = resolveColumns(specs, layout);
    expect(out.find((c) => c.key === 'due')).toMatchObject({ label: 'Customer Due', standardLabel: 'Due Date', visible: false });
    expect(out.find((c) => c.key === 'status')!.visible).toBe(true);
    expect([...out.map((c) => c.key)].sort()).toEqual([...cols.map((c) => c.key)].sort());
    expect(setColumnLabel(layout, out.find((c) => c.key === 'due')!, '').labels).toEqual({});
    expect(isStandardLayout(layout)).toBe(false);
  });

  it('moving skips hidden columns, and stops at the ends', () => {
    const layout = setColumnVisible(EMPTY_LAYOUT, { key: 'due', label: '' }, false);
    const moved = moveColumn(layout, resolveColumns(specs, layout), 'completed', -1);
    const shown = resolveColumns(specs, moved).filter((c) => c.visible).map((c) => c.key);
    expect(shown.indexOf('completed')).toBe(shown.indexOf('kickoff') - 1);
    expect(moveColumn(EMPTY_LAYOUT, resolveColumns(specs), 'assignee', -1)).toBe(EMPTY_LAYOUT);
  });

  it('columns added after a layout was saved land beside their usual neighbor; unknown ones are ignored', () => {
    const saved = { ...EMPTY_LAYOUT, order: ['gone', ...keys().filter((k) => k !== 'due' && k !== 'bpNumber')] };
    const out = keys(saved);
    expect(out).not.toContain('gone');
    expect(out[out.indexOf('kickoff') + 1]).toBe('due');
  });

  it('LTAs get only the custom columns made for them', () => {
    const col = (id: string, categories: string[]) => ({ id, name: id, type: 'text' as const, options: [], categories, createdAt: '' });
    const custom = [col('everywhere', []), col('lta', [LTA_TRACKER]), col('spares', ['spares'])];
    expect(trackerSpecs(LTA_TRACKER, undefined, custom).filter((c) => c.custom).map((c) => c.custom!.id)).toEqual(['lta']);
    expect(trackerSpecs('spares', spares, custom).filter((c) => c.custom).map((c) => c.custom!.id)).toEqual(['everywhere', 'spares']);
  });

  it('a renamed heading imports back to the same field, and the template uses the new names', () => {
    const cols = resolveColumns(specs, setColumnLabel(EMPTY_LAYOUT, { key: 'part', standardLabel: 'Part Number' }, 'Item ID'));
    const headers = templateHeaders(cols.filter((c) => c.visible));
    expect(headers).toContain('Item ID');
    expect(autoMap(headers, [], { part: 'Item ID' })[headers.indexOf('Item ID')]).toBe('part');
  });
});

describe('goals', () => {
  const goal = (extra: Partial<Goal> = {}): Goal => ({ ...defaultLtaGoal(), ...extra });

  it('a year without its own target carries on from the year before, and history is kept', () => {
    const g = withTarget(goal(), 2026, 20, 2026);
    expect([2025, 2026, 2027].map((y) => goalTarget(g, y))).toEqual([15, 20, 20]);
    const next = withTarget(g, 2027, 25, 2026);
    expect([2025, 2026, 2027, 2028].map((y) => goalTarget(next, y))).toEqual([15, 20, 25, 25]);
    expect(goalTarget(withTarget(next, 2027, null, 2026), 2027)).toBe(20);
    // Correcting a past year leaves this year alone.
    const past = withTarget(goal(), 2025, 8, 2026);
    expect([2025, 2026].map((y) => goalTarget(past, y))).toEqual([8, 15]);
  });

  it('LTAs are a team goal until individual tracking is turned on', () => {
    expect(isIndividual(ltaGoalOf(DEFAULT_SETTINGS))).toBe(false);
    expect(isIndividual(goal({ individual: true }))).toBe(true);
    expect(isIndividual(goal({ individual: true, metric: 'manual' }))).toBe(false);
  });

  it('people default to an even share of a count, or the same rate, and can have their own', () => {
    const active = DEFAULT_EMPLOYEES.filter((e) => e.active).length;
    expect(evenShare(15, DEFAULT_EMPLOYEES)).toBe(Math.ceil(15 / active));
    expect(evenShare(1, [])).toBe(1);
    expect(personTarget(goal(), 2026, DEFAULT_EMPLOYEES, 'emp-emily')).toBe(evenShare(15, DEFAULT_EMPLOYEES));
    expect(personTarget(goal({ personTargets: { 'emp-emily': 7 } }), 2026, DEFAULT_EMPLOYEES, 'emp-emily')).toBe(7);
    expect(personTarget(goal({ metric: 'onTime', target: 95 }), 2026, DEFAULT_EMPLOYEES, 'emp-emily')).toBe(95);
  });

  it('reads targets and describes them', () => {
    expect(parseTarget('completed', '12.4')).toBe(12);
    expect(parseTarget('onTime', '101')).toBeNull();
    expect(parseTarget('leadTime', '0')).toBeNull();
    expect(parseTarget('ltas', '')).toBeNull();
    expect(describeTarget(goal({ metric: 'leadTime' }), 20)).toBe('20 days or less');
  });

  it('manual goals use the typed progress; empty years measure nothing for rates', () => {
    const data = { rows: [], agreements: [], today: '2026-07-02' };
    const manual = goalStatus(goal({ metric: 'manual', target: 10, values: { 2026: 12 } }), 2026, data, []);
    expect(manual).toMatchObject({ value: 12, met: true, summary: 'Goal met, 2 over' });
    expect(goalStatus(goal({ metric: 'onTime', target: 95 }), 2026, data, [])).toMatchObject({ value: null, met: false });
    expect(goalStatus(goal({ metric: 'leadTime', target: 20 }), 2026, data, [])).toMatchObject({ value: null, met: false });
  });
});

describe('older workspaces', () => {
  it('keep their LTA number and personal goals as a team goal, once', () => {
    const { goals: _, ...old } = { ...DEFAULT_SETTINGS, ltaGoal: 22, ltaPersonGoals: { 'emp-jay': 4 } };
    const up = normalizeSettings(old as unknown as Settings);
    expect(up.goals).toHaveLength(1);
    expect(up.goals[0]).toMatchObject({ id: LTA_GOAL_ID, target: 22, individual: false, personTargets: { 'emp-jay': 4 } });
    expect(normalizeSettings(up)).toBe(up);
  });

  it('get the note about this version once, and removing it is final', () => {
    const own = { id: 'note-own', version: 'v0.2', date: '2026-12-12', title: 'Ours', body: '', author: '' };
    const { goals: _, ...old } = { ...DEFAULT_SETTINGS, updateNotes: [own] };
    const up = normalizeSettings(old as unknown as Settings);
    expect(up.updateNotes.map((n) => n.version)).toEqual(['v0.3', 'v0.2']);
    expect(normalizeSettings({ ...up, updateNotes: [own] }).updateNotes).toEqual([own]);
  });
});

describe('store', () => {
  const today = todayISO();
  beforeEach(async () => {
    await store.init(new MemoryRepository());
    await store.resetDemo();
  });

  it('adds a proposal type that works end to end, and only removes unused ones', () => {
    const id = store.addCategory({ name: ' Overhaul ', color: '#123456', copyFrom: 'repairs' });
    const cat = store.data.categories.find((c) => c.id === id)!;
    expect(cat).toMatchObject({ name: 'Overhaul', usesPlanningStart: true });
    const p = store.createProposal({ bpNumber: 'B&P-T-9001', category: id, assigneeId: 'emp-jay' });
    expect(store.rows(today).find((r) => r.key === p)!.p.category).toBe(id);
    expect(store.removeCategory(id)).toBeNull();
    expect(store.archiveCategory(id, true)).toBe(true);
    expect(store.get(p)!.category).toBe(id);
    const unused = store.addCategory({ name: 'Unused', color: '#000000' });
    const gone = store.removeCategory(unused)!;
    expect(store.data.categories.some((c) => c.id === unused)).toBe(false);
    store.restoreCategory(gone);
    expect(store.data.categories.some((c) => c.id === unused)).toBe(true);
  });

  it('always leaves one proposal type in use', () => {
    const [first, ...rest] = store.data.categories.map((c) => c.id);
    rest.forEach((id) => expect(store.archiveCategory(id, true)).toBe(true));
    expect(store.archiveCategory(first, true)).toBe(false);
  });

  it('edits goals, keeps the old LTA number in step, and never removes the LTA goal', () => {
    const year = Number(today.slice(0, 4));
    store.saveGoal(withTarget(ltaGoalOf(store.data.settings), year, 18, year));
    expect(store.data.settings.ltaGoal).toBe(18);
    expect(store.removeGoal(LTA_GOAL_ID)).toBeNull();
    const id = store.saveGoal({ name: 'OTD', metric: 'onTime', target: 95, yearTargets: {}, year: null, categoryIds: [], individual: false, personTargets: {} })!;
    store.moveGoal(id, -1);
    expect(store.goals[0].id).toBe(id);
    const gone = store.removeGoal(id)!;
    expect(store.goals).toHaveLength(1);
    store.restoreGoal(gone.goal, gone.index);
    expect(store.goals.map((g) => g.id)).toEqual([id, LTA_GOAL_ID]);
  });

  it('keeps custom values on LTAs through other edits', () => {
    const col = store.addCustomColumn({ name: 'Region', type: 'text', categories: [LTA_TRACKER] });
    const base = { supplier: 'Test', partNumbers: ['P-1'], owner: { employeeId: 'emp-jay', name: 'Jay' }, collaborators: [], signedDate: today, expiresDate: null, fileRef: '', notes: '' };
    const id = store.saveAgreement({ ...base, custom: { [col]: 'East', other: null } });
    expect(store.data.agreements.find((a) => a.id === id)!.custom).toEqual({ [col]: 'East' });
    store.saveAgreement({ ...base, id, notes: 'Changed' });
    expect(store.data.agreements.find((a) => a.id === id)!.custom).toEqual({ [col]: 'East' });
  });

  it('layouts, goals and names never rebuild rows; an edit rebuilds only its own', () => {
    const rows = store.rows(today);
    store.updateSettings({ density: 'compact' });
    store.setColumnLayout('spares', { ...EMPTY_LAYOUT, labels: { due: 'Customer Due' } });
    store.updateCategory('spares', { name: 'Spare parts' });
    store.saveGoal({ ...ltaGoalOf(store.data.settings), individual: true });
    expect(store.rows(today)).toBe(rows);
    const id = rows[0].p.id;
    store.updateProposal(id, { partNumber: 'NEW' });
    const after = store.rows(today);
    expect(after.filter((r) => !rows.includes(r)).every((r) => r.p.id === id)).toBe(true);
    // Calculation settings do rebuild.
    store.updateCategory('repairs', { leadTimeBaseline: 'kickoff' });
    expect(store.rows(today)[0]).not.toBe(after[0]);
  });

  it('recognizes a proposal type from a file or sheet name', () => {
    expect(guessCategory('2025 Spares.xlsx', DEFAULT_CATEGORIES)?.id).toBe('spares');
    expect(guessCategory('Commercial Nuclear log.csv', DEFAULT_CATEGORIES)?.id).toBe('nuclear');
    expect(guessCategory('Sheet1', DEFAULT_CATEGORIES)).toBeUndefined();
    expect(customKey('a')).toBe('cc:a');
  });
});
