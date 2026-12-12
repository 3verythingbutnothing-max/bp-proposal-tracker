import { normalizeAgreement } from '../src/domain/normalize';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { generateSeed } from '../src/data/seed';
import { seedAgreements } from '../src/data/seedAgreements';
import { DEFAULT_EMPLOYEES } from '../src/domain/defaults';
import { cumulativeByMonth, evenShare, goalByOwner, goalProgress, goalScale, personGoal, signedByNow, ltaStatus, parsePartNumbers, tallyPeople, termEnd } from '../src/domain/lta';
import type { Agreement, AppData, LtaPerson } from '../src/domain/types';
import { store } from '../src/state/store';

const emily: LtaPerson = { employeeId: 'emp-emily', name: 'Emily' };
const scpm: LtaPerson = { employeeId: null, name: 'Morgan R.' };
const lta = (signedDate: string, expiresDate: string | null = null, extra: Partial<Agreement> = {}): Agreement => ({
  id: `t-${signedDate}-${Math.random()}`, supplier: 'Test', partNumbers: ['P-1'], owner: emily, collaborators: [], signedDate, expiresDate,
  fileRef: '', notes: '', createdAt: '', updatedAt: '', createdBy: '', source: 'user', ...extra,
});

describe('LTA rules', () => {
  it('derives status from the dates and the expiring-soon window', () => {
    expect(ltaStatus({ expiresDate: null }, '2026-12-11', 90)).toBe('active');
    expect(ltaStatus({ expiresDate: '2026-12-10' }, '2026-12-11', 90)).toBe('expired');
    expect(ltaStatus({ expiresDate: '2026-12-11' }, '2026-12-11', 90)).toBe('expiring'); // last day still counts
    expect(ltaStatus({ expiresDate: '2027-03-11' }, '2026-12-11', 90)).toBe('expiring');
    expect(ltaStatus({ expiresDate: '2027-03-12' }, '2026-12-11', 90)).toBe('active');
  });

  it('term presets end the day before the anniversary, including leap days', () => {
    expect(termEnd('2026-03-04', 3)).toBe('2029-03-03');
    expect(termEnd('2024-02-29', 1)).toBe('2025-02-28');
  });

  it('measures goal progress against an even pace through the year', () => {
    const list = [lta('2026-01-10'), lta('2026-06-01'), lta('2025-12-31'), lta('2027-01-02')];
    const g = goalProgress(list, 2026, 15, '2026-07-02');
    expect(g.signed).toBe(2);
    expect(g.pace).toBeCloseTo(7.5, 0);
    expect(g.ahead).toBeLessThan(0);
    expect(goalProgress(list, 2025, 15, '2026-07-02').complete).toBe(true);
    expect(cumulativeByMonth(list, 2026, '2026-07-02')).toEqual([1, 1, 1, 1, 1, 2, 2, null, null, null, null, null]);
  });

  it('leaves LTAs that don’t count out of the goal but still lists them', () => {
    const riley: LtaPerson = { employeeId: null, name: 'Riley T.', role: 'buyer' };
    const list = [lta('2026-01-01'), lta('2026-02-01', null, { owner: riley, collaborators: [emily], countsTowardGoal: false }), lta('2026-02-02', null, { countsTowardGoal: true })];
    expect(goalProgress(list, 2026, 15, '2026-03-02')).toMatchObject({ signed: 2, offGoal: 1, remaining: 13 });
    expect(cumulativeByMonth(list, 2026, '2026-03-02').slice(0, 3)).toEqual([1, 2, 2]);
    const t = tallyPeople(list, DEFAULT_EMPLOYEES);
    expect(t.find((x) => x.person.name === 'Riley T.')).toMatchObject({ owned: 1, towardGoal: 0 });
    expect(t.reduce((n, x) => n + x.towardGoal, 0)).toBe(2);
  });

  it('the goal bar runs past the goal, and further once the goal is beaten', () => {
    expect(goalScale(15, 12)).toEqual({ max: 20, ticks: [0, 5, 10, 15, 20] });
    expect(goalScale(15, 23).max).toBe(25);
    expect(goalScale(20, 0).max).toBe(30);
    expect(goalScale(1, 0).max).toBeGreaterThan(1);
  });

  it('individual goals default to an even share and can be set per person', () => {
    const active = DEFAULT_EMPLOYEES.filter((e) => e.active).length;
    expect(evenShare(15, DEFAULT_EMPLOYEES)).toBe(Math.ceil(15 / active));
    expect(evenShare(1, [])).toBe(1);
    expect(personGoal({ ltaGoal: 15 }, DEFAULT_EMPLOYEES, 'emp-emily')).toBe(evenShare(15, DEFAULT_EMPLOYEES));
    expect(personGoal({ ltaGoal: 15, ltaPersonGoals: { 'emp-emily': 7 } }, DEFAULT_EMPLOYEES, 'emp-emily')).toBe(7);
  });

  it('credits goal LTAs to the owner only, adding up to the goal count', () => {
    const list = [lta('2026-01-01', null, { owner: scpm, collaborators: [emily] }), lta('2026-02-01'), lta('2026-03-01', null, { countsTowardGoal: false }), lta('2025-11-01'), lta('2025-01-15')];
    const m = goalByOwner(list, 2026);
    expect(m.get('emp:emp-emily')).toBe(1);
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(goalProgress(list, 2026, 15, '2026-12-12').signed);
    expect(signedByNow(list, 2025, '2026-06-30')).toBe(2);
    expect(signedByNow(list, 2025, '2026-06-30', true)).toBe(1); // same point last year
  });

  it('counts owners and collaborators per person, teammates first', () => {
    const list = [lta('2026-01-01', null, { owner: scpm, collaborators: [emily] }), lta('2026-02-01')];
    const t = tallyPeople(list, DEFAULT_EMPLOYEES);
    expect(t[0]).toMatchObject({ key: 'emp:emp-emily', owned: 1, collaborated: 1 });
    expect(t[1]).toMatchObject({ key: 'name:morgan r.', owned: 1, collaborated: 0 });
  });

  it('cleans part numbers', () => {
    expect(parsePartNumbers(' A-1, a-1\nB-2;; ')).toEqual(['A-1', 'B-2']);
  });

  it('sample LTAs are fixed records and never dated after the anchor', () => {
    const a = seedAgreements('2026-12-11', DEFAULT_EMPLOYEES);
    const b = seedAgreements('2026-12-11', DEFAULT_EMPLOYEES);
    expect(a).toEqual(b);
    expect(a.every((x) => x.signedDate <= '2026-12-11' && x.source === 'seed')).toBe(true);
    expect(new Set(a.map((x) => x.id)).size).toBe(a.length);
    expect(a.filter((x) => x.signedDate.startsWith('2026')).length).toBeLessThan(15);
  });
});

describe('LTAs in the store', () => {
  beforeEach(async () => {
    await store.init(new MemoryRepository());
    await store.resetDemo();
  });

  it('adds, edits and removes LTAs; the owner is never also a collaborator', () => {
    const id = store.saveAgreement({ supplier: ' Acme ', partNumbers: ['X-1', 'x-1', 'Y-2'], owner: emily, collaborators: [emily, scpm, scpm], signedDate: '2026-12-01', expiresDate: null, fileRef: ' S:\\LTAs\\a.pdf ', notes: '' });
    const a = store.agreements.find((x) => x.id === id)!;
    expect(a).toMatchObject({ supplier: 'Acme', partNumbers: ['X-1', 'Y-2'], collaborators: [scpm], fileRef: 'S:\\LTAs\\a.pdf', source: 'user' });
    store.saveAgreement({ ...a, supplier: 'Acme Corp' });
    expect(store.agreements.filter((x) => x.id === id)).toHaveLength(1);
    expect(store.agreements.find((x) => x.id === id)!.supplier).toBe('Acme Corp');
    const gone = store.removeAgreement(id)!;
    expect(store.agreements.some((x) => x.id === id)).toBe(false);
    store.restoreAgreements([gone]);
    expect(store.agreements.some((x) => x.id === id)).toBe(true);
  });

  it('new LTAs count toward the goal unless unchecked, and a person keeps one role everywhere', () => {
    const base = { supplier: 'Acme', partNumbers: ['X-1'], collaborators: [], signedDate: '2026-12-01', expiresDate: null, fileRef: '', notes: '' };
    const first = store.saveAgreement({ ...base, owner: { employeeId: null, name: 'Sam P.' } });
    const second = store.saveAgreement({ ...base, owner: { employeeId: null, name: 'Sam P.', role: 'buyer' }, countsTowardGoal: false });
    const get = (id: string) => store.agreements.find((a) => a.id === id)!;
    expect(get(first)).toMatchObject({ countsTowardGoal: true, owner: { name: 'Sam P.', role: 'buyer' } });
    expect(get(second).countsTowardGoal).toBe(false);
    store.saveAgreement({ ...get(second), notes: 'Edited' });
    expect(get(second).countsTowardGoal).toBe(false);
  });

  it('removing samples keeps the team’s own LTAs and can be undone', () => {
    const id = store.saveAgreement({ supplier: 'Mine', partNumbers: ['M-1'], owner: emily, collaborators: [], signedDate: '2026-12-01', expiresDate: null, fileRef: '', notes: '' });
    const before = store.agreements.length;
    const gone = store.removeSampleAgreements();
    expect(gone.length).toBe(before - 1);
    expect(store.agreements.map((a) => a.id)).toEqual([id]);
    store.restoreAgreements(gone);
    expect(store.agreements.length).toBe(before);
  });

  it('a workspace from before LTAs gets the samples once, and not again after they are removed', async () => {
    const old = structuredClone(generateSeed('2026-12-08')) as AppData;
    delete (old as Partial<AppData>).agreements;
    delete old.meta.ltaSamples;
    const repo = new MemoryRepository();
    await repo.save(old);
    await store.init(repo);
    expect(store.agreements.length).toBeGreaterThan(20);
    expect(store.data.meta.ltaSamples).toBe(true);
    store.removeSampleAgreements();
    await store.flush();
    await store.init(repo);
    expect(store.agreements).toHaveLength(0);
  });

  it('restoring a backup from before LTAs keeps the current LTAs', () => {
    const id = store.saveAgreement({ supplier: 'Keep', partNumbers: ['K-1'], owner: emily, collaborators: [], signedDate: '2026-12-01', expiresDate: null, fileRef: '', notes: '' });
    const backup = structuredClone(store.data) as Partial<AppData>;
    delete backup.agreements;
    store.replaceAll(backup as AppData);
    expect(store.agreements.some((a) => a.id === id)).toBe(true);
  });
});

describe('sample people from before LTAs were limited to Supply Chain PMs', () => {
  it('drops the old department names and leaves every other record untouched', () => {
    const old = lta('2026-01-01', null, { owner: { employeeId: null, name: 'Dana K. (Quality)' }, collaborators: [emily, { employeeId: null, name: 'Priya S. (Program Office)' }], createdBy: 'Dana K. (Quality)' });
    expect(normalizeAgreement(old)).toMatchObject({ owner: { name: 'Dana K.' }, collaborators: [emily, { employeeId: null, name: 'Priya S.' }], createdBy: 'Dana K.' });
    const fine = lta('2026-01-01', null, { owner: scpm });
    expect(normalizeAgreement(fine)).toBe(fine);
  });
});
