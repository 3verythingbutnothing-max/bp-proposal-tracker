import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { completedIn, monthlySeries, summarize } from '../src/domain/analytics';
import { resolveColumns, trackerSpecs } from '../src/domain/columns';
import * as csv from '../src/domain/csv';
import { defaultLtaGoal, goalStatus } from '../src/domain/goals';
import { autoMap, buildCandidates, type MapTarget } from '../src/domain/importer';
import { emptyComplexity } from '../src/domain/scoring';
import { Configuration } from '../src/pages/Configuration';
import { csvValue } from '../src/pages/tracker/cells';
import { useLookups } from '../src/state/hooks';
import { store, uid } from '../src/state/store';
import { setUI } from '../src/state/ui';
import * as ui from '../src/ui/primitives';

// Read real store snapshots in a static render. Intercept only the download and button click.
vi.mock('react', async (load) => ({
  ...await load<typeof import('react')>(), useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));
const today = '2026-12-14';
const input = { bpNumber: 'OWN-1', category: 'spares', assigneeId: 'emp-emily', kickoffDate: '2026-01-01' };
const scores = { lineItems: 2, commodity: 1, supplier: 1, obsolescence: 1, otherEng: 1 } as const;
const refresh = { requestedDate: '2026-02-01', dueDate: null };
const dims = { employeeIds: [], categoryIds: [], tiers: [], refresh: 'all' as const };
const rows = () => store.rows(today);
const read = (cells: string[], mapping: MapTarget[]) => buildCandidates({
  ...store.data, rows: [cells], mapping, defaultCategory: 'spares', customColumns: store.customColumns,
  existing: store.data.proposals, config: store.activeConfig, actor: 'Review', makeId: uid, now: today,
})[0];

beforeEach(async () => {
  vi.restoreAllMocks();
  await store.init(new MemoryRepository());
  await store.replaceAll({ ...store.data, proposals: [] });
});

it('round-trips the original completion, owner, shared credit and eligibility in the all-proposals CSV', async () => {
  const id = store.createProposal(input);
  store.completeProposal(id, '2026-01-02');
  store.addRefresh(id, refresh);
  store.updateProposal(id, { collaboratorIds: ['emp-jay'] });
  store.completeProposal(id, '2026-02-02');
  store.setTracked(id, 'firstPass', false);
  store.updateProposal(id, { assigneeId: 'emp-giselle' });
  setUI({ route: { path: ['config'], query: new URLSearchParams('section=data') } });
  const buttons = vi.spyOn(ui, 'Button');
  const file = vi.spyOn(csv, 'downloadText').mockImplementation(() => {});
  renderToStaticMarkup(createElement(Configuration));
  buttons.mock.calls.find(([p]) => p.children === 'Export CSV')![0].onClick!(null!);
  const [header, ...body] = csv.parseCSV(file.mock.calls[0][1]);
  const credit = () => rows().map(r => [r.p.completedDate, r.creditIds, summarize([r]).firstPass.eligible]);
  const before = credit();
  await store.replaceAll({ ...store.data, proposals: [] });
  const imported = buildCandidates({
    ...store.data, rows: body, mapping: autoMap(header), defaultCategory: 'spares', customColumns: store.customColumns,
    existing: store.data.proposals, config: store.activeConfig, actor: 'Review', makeId: uid, now: today,
  });
  expect(body).toHaveLength(2);
  expect(imported).toHaveLength(1);
  expect(imported[0].proposal.rounds).toHaveLength(1);
  store.importProposals(imported.filter(c => c.include).map(c => c.proposal));
  expect(credit()).toEqual(before);
});

it('skips a duplicate archived kickoff by default', () => {
  const id = store.createProposal(input);
  store.completeProposal(id, '2026-01-02');
  store.addRefresh(id, refresh);
  const c = read(['OWN-1','Emily','2026-01-01','2026-01-02'], ['bpNumber','assignee','kickoff','completed']);
  if (c.include) store.importProposals([c.proposal]);
  expect([c.duplicateOf, summarize(rows().filter(r => r.p.status === 'completed')).completed]).toEqual([id, 1]);
});

it('keeps shared credit after an inline reassignment to a collaborator', () => {
  const goal = { ...defaultLtaGoal(3), id: 'completed', metric: 'completed' as const, individual: true, categoryIds: ['spares'] };
  const jay = () => goalStatus(goal, 2026, { today, rows: rows(), agreements: [] }, store.data.employees, 'emp-jay').value;
  const id = store.createProposal({ ...input, collaboratorIds: ['emp-jay'] });
  store.completeProposal(id, '2026-01-02');
  expect(jay()).toBe(1);
  store.updateProposal(id, { assigneeId: 'emp-jay' });
  expect([jay(), rows()[0].shared]).toEqual([1, true]);
});

it('leaves the unscored original incomplete when the refresh is scored', () => {
  const id = store.createProposal(input);
  store.completeProposal(id, '2026-01-02');
  store.addRefresh(id, refresh);
  store.scoreProposal(id, { ...emptyComplexity(), scores });
  expect(summarize(rows().filter(r => r.historical)).complexity.avg).toBeNull();
});

it('preserves exact custom headings ahead of aliases in a Spares tracker export', () => {
  store.updateCategory('spares', { criteria: ['lineItems','commodity','supplier','obsolescence'] });
  const id = store.createProposal(input);
  const k = store.addCustomColumn({ name: 'Type', type: 'text', categories: ['spares'] });
  const eng = store.addCustomColumn({ name: 'Other Eng', type: 'text', categories: ['spares'] });
  store.setCustomValue(id, k, 'Repairs');
  store.setCustomValue(id, eng, '3');
  const cols = resolveColumns(trackerSpecs('spares', store.data.categories[0], store.customColumns)).filter(c => c.visible);
  const [head, body] = csv.parseCSV(csv.toCSV([cols.map(c => c.label), cols.map(c => csvValue(c, rows()[0], useLookups()))]));
  store.deleteProposal(id);
  const c = read(body, autoMap(head, store.customColumns));
  expect(c.include).toBe(true);
  expect([c.proposal.category, c.proposal.custom?.[k], c.proposal.custom?.[eng]]).toEqual(['spares', 'Repairs', '3']);
});

it('reads Corrections Required = Yes as corrections', () => {
  const c = read(['OWN-1','Emily','2026-01-02','Yes'], autoMap(['B&P Number','Assigned To','Date Completed','Corrections Required']));
  store.importProposals([c.proposal]);
  expect(summarize(rows()).firstPass.rate).toBe(0);
});

it('exports the frozen score after a threshold change', () => {
  const id = store.createProposal({ ...input, complexity: { ...emptyComplexity(), scores, lineItemCount: 50 } });
  store.completeProposal(id, '2026-01-02');
  const cfg = structuredClone(store.activeConfig);
  cfg.criteria[0].thresholds![0].max = 59;
  cfg.criteria[0].thresholds![1].min = 60;
  expect(store.activateScoring(cfg, 'move boundary').ok).toBe(true);
  const col = resolveColumns(trackerSpecs('spares', store.data.categories[0], [])).find(c => c.key === 'lineItems')!;
  expect(csvValue(col, rows()[0], useLookups())).toBe(store.get(id)!.complexitySnapshot!.scores.lineItems);
});

it('counts completions from an older file with no kickoff in the same month as the KPI', () => {
  store.importProposals([read(['OWN-1','Emily','2024-02-29'], ['bpNumber','assignee','completed']).proposal]);
  const done = completedIn(rows(), { ...dims, start: '2024-02-01', end: '2024-02-29' });
  expect(monthlySeries(rows(), 2024, dims, 'completed', today)[1].value).toBe(done.length);
});
