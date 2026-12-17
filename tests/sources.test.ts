import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { seedSources } from '../src/data/seedAgreements';
import { DEFAULT_EMPLOYEES } from '../src/domain/defaults';
import { AGREEMENT_FIELDS, matchHeaders, planAgreements, planSources } from '../src/domain/sheetImport';
import { byPart, sourceIssues } from '../src/domain/sources';
import type { AltSource } from '../src/domain/types';
import { store } from '../src/state/store';

const src = (partNumber: string, supplier: string, extra: Partial<AltSource> = {}): AltSource => ({
  id: `s-${partNumber}-${supplier}`, partNumber, supplier, addedDate: '2026-06-01', addedBy: 'Emily', notes: '', createdAt: '', updatedAt: '', source: 'user', ...extra,
});

describe('alternate sources', () => {
  it('groups sources by part and refuses the same supplier twice for a part', () => {
    const list = [src('B-2', 'Zeta Supply'), src('A-1', 'North Works'), src('a-1 ', 'Alder Parts')];
    const groups = byPart(list);
    expect(groups.map((g) => g.partNumber)).toEqual(['A-1', 'B-2']);
    expect(groups[0].sources.map((s) => s.supplier)).toEqual(['Alder Parts', 'North Works']);
    expect(sourceIssues({ partNumber: 'A-1', supplier: 'north  works', addedDate: '2026-06-02' }, list)[0]).toMatch(/already listed/);
    expect(sourceIssues({ partNumber: '', supplier: '', addedDate: 'x' }, list)).toHaveLength(3);
  });

  it('sample sources are fixed and never dated after the anchor', () => {
    const a = seedSources('2026-12-11', DEFAULT_EMPLOYEES);
    expect(a).toEqual(seedSources('2026-12-11', DEFAULT_EMPLOYEES));
    expect(a.every((s) => s.addedDate <= '2026-12-11')).toBe(true);
    expect(new Set(a.map((s) => s.id)).size).toBe(a.length);
  });
});

describe('spreadsheet import', () => {
  it('finds columns by heading and alias, in any order', () => {
    const m = matchHeaders(['Notes', 'Vendor', 'P/N', 'Start Date', 'Valid Through', 'is LTA'], AGREEMENT_FIELDS);
    expect(m).toMatchObject({ supplier: 1, parts: 2, received: 3, expires: 4, lta: 5, notes: 0, program: -1 });
  });

  it('checks each agreement row like the editor and keeps only good ones', () => {
    const me = { employeeId: 'emp-emily', name: 'Emily' };
    const rows = [
      ['Price agreements export'],
      ['Supplier', 'Part numbers', 'Received', 'Expires', 'Program', 'Owner', 'LTA'],
      ['North Works', 'A-1; A-2', '2026-01-15', '2027-01-14', 'Atlas', '', ''],
      ['', 'B-1', '2026-01-15', '', '', '', ''],
      ['Alder Parts', 'C-1', '01/15/2026', '2026-03-01', '', 'Riley T.', ''],
      ['Zeta Supply', 'D-1', 'soon', '', '', '', ''],
      ['Zeta Supply', 'D-2', '2026-02-01', '2026-09-30', '', '', 'yes'],
      ['Zeta Supply', 'D-3', '2026-02-01', '', '', '', 'maybe'],
      [],
    ];
    const plan = planAgreements(rows, { employees: DEFAULT_EMPLOYEES, agreements: [], me });
    expect(plan.missing).toEqual([]);
    expect(plan.rows.map((r) => r.row)).toEqual([3, 4, 5, 6, 7, 8]);
    const [good, noSupplier, short, badDate, marked, badLta] = plan.rows;
    expect(good.errors).toEqual([]);
    expect(good.values[0]).toMatchObject({ supplier: 'North Works', partNumbers: ['A-1', 'A-2'], program: 'Atlas', owner: me, expiresDate: '2027-01-14' });
    expect(noSupplier.errors).toEqual(['Add the supplier.']);
    expect(short.errors[0]).toMatch(/at least 6 months/);
    expect(badDate.errors).toEqual(['Received “soon” isn’t a date.']);
    expect(marked.values[0]).toMatchObject({ lta: true });
    expect(badLta.errors[0]).toMatch(/yes or no/);
  });

  it('reports missing required columns instead of guessing', () => {
    expect(planAgreements([['Vendor', 'Notes'], ['North Works', '']], { employees: [], agreements: [], me: null }).missing).toEqual(['Part numbers', 'Received']);
  });

  it('splits sources across parts and suppliers and skips ones already listed', () => {
    const rows = [
      ['Part', 'Suppliers', 'Date'],
      ['A-1, A-2', 'North Works; Alder Parts', '2026-05-01'],
      ['B-1', 'Zeta Supply', ''],
      ['C-1', '', ''],
    ];
    const plan = planSources(rows, { sources: [src('B-1', 'Zeta Supply')], today: '2026-12-17' });
    expect(plan.rows[0].values).toHaveLength(4);
    expect(plan.rows[1].errors[0]).toMatch(/already listed/);
    expect(plan.rows[2].errors).toEqual(['Add the supplier.']);
  });
});

describe('alternate sources in the store', () => {
  beforeEach(async () => {
    await store.init(new MemoryRepository());
    await store.resetDemo();
  });

  it('adds, edits, imports and removes sources with the person who added them', () => {
    const before = store.sources.length;
    const id = store.saveSource({ partNumber: ' NEW-1 ', supplier: 'North Works', addedDate: '2026-12-01', notes: '' })!;
    expect(store.sources.find((s) => s.id === id)).toMatchObject({ partNumber: 'NEW-1', addedBy: store.actor(), source: 'user' });
    const s = store.sources.find((x) => x.id === id)!;
    store.saveSource({ ...s, notes: 'Approved' }, s);
    expect(store.sources.find((x) => x.id === id)!.notes).toBe('Approved');
    const ids = store.importSources([{ partNumber: 'NEW-2', supplier: 'Alder Parts', addedDate: '2026-12-02', notes: '' }]);
    expect(store.sources.length).toBe(before + 2);
    const gone = store.removeSources([id, ...ids]);
    expect(store.sources.length).toBe(before);
    store.restoreSources(gone);
    expect(store.sources.length).toBe(before + 2);
  });
});
