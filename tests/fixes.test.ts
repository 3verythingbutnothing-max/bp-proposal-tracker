import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { EMPTY_LAYOUT, resolveColumns, searchCustom, trackerSpecs } from '../src/domain/columns';
import { DEFAULT_CATEGORIES, DEFAULT_EMPLOYEES, DEFAULT_TAGS, defaultScoringConfig } from '../src/domain/defaults';
import { goalYears, defaultLtaGoal, withTarget } from '../src/domain/goals';
import { autoMap, buildCandidates, isAmbiguousName, templateHeaders, unknownNames, type MapTarget } from '../src/domain/importer';
import { merge3, mergeRecord, revertChange } from '../src/domain/merge';
import { computeComplexity, emptyComplexity, snapshotFrom, snapshotResult } from '../src/domain/scoring';
import type { Category, Employee } from '../src/domain/types';
import { store } from '../src/state/store';

const config = defaultScoringConfig('2026-01-01T00:00:00Z');
const build = (rows: string[][], mapping: MapTarget[], extra: Partial<Parameters<typeof buildCandidates>[0]> = {}) => {
  let n = 0;
  return buildCandidates({ rows, mapping, defaultCategory: 'spares', employees: DEFAULT_EMPLOYEES, categories: DEFAULT_CATEGORIES, tags: DEFAULT_TAGS, existing: [], config, actor: 'T', makeId: () => `x${n++}`, now: '2026-12-01T00:00:00Z', ...extra });
};

describe('merging', () => {
  it('keeps changes to different fields, and list items from both sides in order', () => {
    expect(merge3({ a: 1, b: 1, l: [{ id: '1' }] }, { a: 2, b: 1, l: [{ id: '1' }, { id: '2' }] }, { a: 1, b: 3, l: [{ id: '0' }, { id: '1' }] })).toEqual({ a: 2, b: 3, l: [{ id: '0' }, { id: '1' }, { id: '2' }] });
    expect(merge3(['a', 'b', 'c'], ['c', 'b', 'a'], ['a', 'b', 'c', 'd'])).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd']));
  });
  it('a removal on one side sticks, unless the other side changed that item', () => {
    const base = [{ id: '1', t: 'x' }, { id: '2', t: 'y' }];
    expect(merge3(base, [base[0]], base)).toEqual([base[0]]);
    expect(merge3(base, [base[0]], [base[0], { id: '2', t: 'new' }])).toEqual([base[0], { id: '2', t: 'new' }]);
    expect(mergeRecord<{ t: number }>({ t: 1 }, null, { t: 2 })).toEqual({ t: 2 });
  });
  it('undo leaves later changes alone and never brings back a deleted record', () => {
    expect(revertChange({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 2, b: 5 })).toEqual({ a: 1, b: 5 });
    expect(revertChange({ a: 1 }, { a: 2 }, { a: 3 })).toEqual({ a: 3 });
    expect(revertChange<{ a: number }>({ a: 1 }, { a: 2 }, null)).toBeNull();
  });
});

describe('import matching', () => {
  it('reads back every heading of a template, for every proposal type', () => {
    for (const cat of DEFAULT_CATEGORIES) {
      const cols = resolveColumns(trackerSpecs(cat.id, cat, []), EMPTY_LAYOUT).map((c) => ({ ...c, visible: true }));
      const headers = templateHeaders(cols);
      expect(headers).toContain('Tags');
      expect(headers).toContain('Refresh');
      expect(headers.filter((_, i) => autoMap(headers)[i] === 'ignore')).toEqual([]);
      // A full tracker export too: only the calculated columns are left out.
      const all = cols.map((c) => c.label);
      const map = autoMap(all);
      for (const c of cols) expect(map[all.indexOf(c.label)], c.label).toBe(templateHeaders([c]).includes(c.label) ? c.key : 'ignore');
    }
  });
  it('never takes a count for a score, or a status for a note', () => {
    expect(autoMap(['Status', 'Line Items', 'Line Item Score', 'Notes'])).toEqual(['ignore', 'ignore', 'lineItems', 'notes']);
    expect(autoMap(['Person', 'B&P Number', 'Owner'], [], { weighted: 'Person', assignee: 'Owner' })).toEqual(['ignore', 'bpNumber', 'assignee']);
  });
  it('a type’s name wins over another type’s old id', () => {
    const categories: Category[] = DEFAULT_CATEGORIES.map((c) => (c.id === 'spares' ? { ...c, name: 'Kits' } : c.id === 'repairs' ? { ...c, name: 'Spares' } : c));
    const pick = (name: string) => build([['B1', name, 'Emily']], ['bpNumber', 'category', 'assignee'], { categories })[0].proposal.category;
    expect([pick('Spares'), pick('Kits')]).toEqual(['repairs', 'spares']);
  });
  it('asks when a name could be two people, and the full name settles it', () => {
    const sam = (n: number, fullName: string): Employee => ({ id: `s${n}`, fullName, displayName: 'Sam', initials: `S${n}`, color: '#333', active: true, order: 9 + n });
    const employees = [...DEFAULT_EMPLOYEES, sam(1, 'Sam Able'), sam(2, 'Sam Baker')];
    expect(isAmbiguousName('Sam', employees)).toBe(true);
    expect(isAmbiguousName('Nobody', employees)).toBe(false);
    expect(unknownNames([['Sam'], ['Sam Baker'], ['Emily']], ['assignee'], employees)).toEqual(['Sam']);
    const rows = build([['B1', 'Sam'], ['B2', 'Baker, Sam']], ['bpNumber', 'assignee'], { employees });
    expect(rows[0].errors).toEqual(['More than one person matches “Sam”']);
    expect(rows[0].include).toBe(false);
    expect(rows[1].proposal.assigneeId).toBe('s2');
  });
  it('only asks for the scores the type uses', () => {
    const categories = DEFAULT_CATEGORIES.map((c) => (c.id === 'spares' ? { ...c, criteria: ['lineItems' as const, 'supplier' as const] } : c));
    const mapping: MapTarget[] = ['bpNumber', 'assignee', 'completed', 'lineItems', 'supplier'];
    const [full, part, none] = build([['B1', 'Emily', '2026-03-01', '2', '3'], ['B2', 'Emily', '2026-03-01', '2', ''], ['B3', 'Emily', '2026-03-01', '', '']], mapping, { categories });
    expect(full.warnings).toEqual([]);
    expect(full.proposal.complexitySnapshot).not.toBeNull();
    expect(part.warnings.join()).toContain('1 complexity score missing');
    expect(none.proposal.untracked).toContain('complexity');
  });
  it('reads first-pass accuracy the way the tracker exports it', () => {
    const [a, b] = build([['B1', 'Emily', '2026-03-01', 'First-pass accurate'], ['B2', 'Emily', '2026-03-01', 'Corrections required']], ['bpNumber', 'assignee', 'completed', 'firstPass']);
    expect([a.proposal.firstPass.status, b.proposal.firstPass.status]).toEqual(['accurate', 'corrections']);
    expect(a.warnings).toEqual([]);
  });
});

describe('in the store', () => {
  beforeEach(async () => store.init(new MemoryRepository()));
  const active = () => store.data.proposals.filter((p) => p.status === 'active');

  it('completes several proposals as one step', () => {
    const before = active().slice(0, 3);
    expect(store.completeProposals(before.map((p) => p.id))).toBe(3);
    const undo = store.undoLatest();
    store.updateProposal(active()[0].id, { partNumber: 'later' });
    undo();
    expect(before.map((p) => store.get(p.id)!.status)).toEqual(['active', 'active', 'active']);
    expect(store.data.proposals.some((p) => p.partNumber === 'later')).toBe(true);
  });

  it('scores a completed proposal and recalculates it in one undo step', () => {
    const p = store.data.proposals.find((x) => x.status === 'completed' && x.complexitySnapshot)!;
    store.scoreProposal(p.id, structuredClone(p.complexity));
    expect(store.get(p.id)).toBe(p); // nothing changed, nothing rewritten
    const scores = { ...p.complexity.scores, supplier: p.complexity.scores.supplier === 5 ? (1 as const) : (5 as const) };
    store.scoreProposal(p.id, { ...p.complexity, scores });
    expect(store.get(p.id)!.complexitySnapshot!.final).not.toBe(p.complexitySnapshot!.final);
    store.undoLatest()();
    expect(store.get(p.id)!.complexitySnapshot).toEqual(p.complexitySnapshot);
    expect(store.get(p.id)!.complexity).toEqual(p.complexity);
  });

  it('keeps a proposal type that a goal is limited to', () => {
    const type = store.addCategory({ name: 'Kits', color: '#123456' });
    store.saveGoal({ name: 'Kits', metric: 'completed', target: 5, yearTargets: {}, year: null, categoryIds: [type], individual: false, personTargets: {} });
    expect(store.removeCategory(type)).toBeNull();
    expect(store.archiveCategory(type, true)).toBe(true);
  });
});

it('a finished proposal’s breakdown is the one it was scored with, whatever its type uses now', () => {
  const inputs = { ...emptyComplexity(), scores: { lineItems: 3, commodity: 2, supplier: 4, obsolescence: 1, otherEng: 5 } as const, rangeBoms: 2 };
  const cat = DEFAULT_CATEGORIES.find((c) => c.rangeBomsApply)!;
  const was = computeComplexity(inputs, config, cat);
  const shown = snapshotResult(snapshotFrom(was, '')!, config, { rangeBomsApply: false });
  expect(shown.breakdown.map((b) => [b.criterion.id, b.contribution])).toEqual(was.breakdown.map((b) => [b.criterion.id, b.contribution]));
  expect([shown.base, shown.adjustment, shown.final, shown.tier]).toEqual([was.base, was.adjustment, was.final, was.tier]);
});

it('search finds custom values, and goals offer every year they were set up for', () => {
  const col = { id: 'c', name: 'Customer', type: 'text' as const, options: [], categories: [], createdAt: '' };
  expect(searchCustom({ c: 'Blue Harbor' }, [col], 'harbor')).toBe(true);
  expect(searchCustom({ old: 'Blue Harbor' }, [col], 'harbor')).toBe(false);
  expect(goalYears(withTarget(defaultLtaGoal(), 2030, 40, 2026))).toEqual([2030]);
});
