/** Dialogs and pages drawn with React in a small DOM, while another person changes the same data. */
import { parseHTML } from 'linkedom';
import { act, createElement as h, type ReactElement } from 'react';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { MemoryRepository, type LiveHandlers } from '../src/data/repository';
import { store } from '../src/state/store';
import { getUI, setUI } from '../src/state/ui';
import { EMPTY_LAYOUT } from '../src/domain/columns';
import * as analytics from '../src/domain/analytics';
import { todayISO } from '../src/domain/dates';

const win = parseHTML('<html><body><main></main></body></html>').window;
win.document.oninput = null;
win.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;
// Like a browser: changing the hash tells the app about the new route.
const where = { current: '' };
vi.stubGlobal('location', {
  get hash() { return where.current; },
  set hash(v: string) {
    where.current = v;
    const [path, q] = v.replace(/^#\/?/, '').split('?');
    setUI({ route: { path: path.split('/').filter(Boolean), query: new URLSearchParams(q) } });
  },
});
for (const prop of ['offsetWidth', 'offsetLeft', 'offsetTop', 'offsetHeight']) {
  Object.defineProperty(win.HTMLElement.prototype, prop, {get: () => 0});
}
vi.stubGlobal('window', win);
vi.stubGlobal('document', win.document);
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
const { createRoot } = await import('react-dom/client');
const { GoalsSection } = await import('../src/pages/config/Goals');
const { TrackerColumnsSection } = await import('../src/pages/config/TrackerColumns');
const { LtaEditor } = await import('../src/ui/LtaParts');
const { ProposalDrawer } = await import('../src/ui/ProposalDrawer');
const { AddRefreshModal } = await import('../src/ui/NewActionModal');
const { Analytics } = await import('../src/pages/Analytics');

const { Ltas } = await import('../src/pages/Ltas');
const { Sources } = await import('../src/pages/Sources');
const { Overview } = await import('../src/pages/Overview');

let root: ReturnType<typeof createRoot>;
let remote: LiveHandlers;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T17:00:00Z'));
  await store.init(Object.assign(new MemoryRepository(), { listen(h: LiveHandlers) { remote = h; } }));
  setUI({ toasts: [], route: {path:['config'], query:new URLSearchParams()}, analytics: null });
  root = createRoot(document.querySelector('main')!);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const mount = (node: ReactElement) => act(() => root.render(node));
const el = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(() => el(selector).click());
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const latest = () => getUI().toasts.at(-1)!;

test('reselecting the current metric keeps individual targets', () => {
  const personTargets = { [store.data.employees[0].id]: 7 };
  const id = store.saveGoal({ name: 'Closed', metric: 'completed', target: 20, year: null,
    categoryIds: [], yearTargets: {}, individual: true, personTargets });
  mount(h(GoalsSection));
  click('[aria-label="Edit Closed"]');
  click('.modal .emp-option[aria-pressed="true"]');
  click('.modal-foot .btn-primary');
  expect(store.goals.find(g => g.id === id)?.personTargets).toEqual(personTargets);
});

test('Undo of Use on all preserves a later rename on another tracker', () => {
  const [a,b] = store.data.categories;
  store.setColumnLayout(a.id, {...EMPTY_LAYOUT, hidden:['part']});
  setUI({route:{path:['config'],query:new URLSearchParams({tracker:a.id})}});
  mount(h(TrackerColumnsSection));
  click('.col-panel-foot button:nth-child(2)');
  const undo = latest().action!.run;
  expect(store.columnLayout(b.id).hidden).toContain('part');
  act(() => store.setColumnLayout(b.id, {...store.columnLayout(b.id), labels:{due:'Deadline'}}));
  act(undo);
  expect(store.columnLayout(b.id).labels.due).toBe('Deadline');
});

test('editing a deleted LTA cannot create a replacement', () => {
  const agreement = store.agreements[0];
  mount(h(LtaEditor, { open:true, agreement, onClose() {} }));
  act(() => remote.onOps([{c:'agreements',id:agreement.id,v:null}]));
  const before = store.agreements.length;
  click('.modal-foot .btn-primary');
  expect(store.agreements).toHaveLength(before);
});

test('a rejected refresh cannot undo a previous unrelated edit', () => {
  const p = store.data.proposals.find(p => p.status === 'completed' && p.completedDate! <= todayISO())!;
  const other = store.data.proposals.find(o => o.id !== p.id)!;
  store.updateProposal(other.id,{partNumber:'KEEP'});
  mount(h(AddRefreshModal, { proposalId:p.id, onClose() {} }));
  act(() => remote.onOps([{c:'proposals',id:p.id,v:{...p,status:'active',completedDate:null,completedBy:null,complexitySnapshot:null}}]));
  click('.modal-foot .btn-primary');
  expect.soft(latest()?.tone).not.toBe('success');
  act(() => { latest()?.action?.run(); });
  expect(store.get(other.id)?.partNumber).toBe('KEEP');
});

test('leaving Complexity flushes only the edited score', () => {
  const id = store.createProposal({bpNumber:'Probe', category:store.data.categories[0].id,assigneeId:store.data.employees[0].id});
  mount(h(ProposalDrawer,{id}));
  click('.drawer-tab:nth-of-type(2)');
  click('.crit-row:first-child .score-btn:last-child');
  const p = store.get(id)!;
  act(() => remote.onOps([{c:'proposals',id,v:{...p,complexity:{...p.complexity,scores:{...p.complexity.scores,supplier:4}}}}]));
  click('.drawer-tab:first-of-type');
  expect(store.get(id)?.complexity.scores).toMatchObject({lineItems:5,supplier:4});
});

test('an employee deep link allows choosing someone else', () => {
  const [a,b] = store.data.employees.filter(e=>e.active).sort((x,y)=>x.order-y.order);
  setUI({route:{path:['analytics'],query:new URLSearchParams({view:'individual',employee:a.id})}});
  mount(h(Analytics));
  tick(60);
  const series = vi.spyOn(analytics, 'monthlySeries');
  click('.emp-tab:nth-child(2)');
  const counts = series.mock.calls.map(([, , dims]) => dims.employeeIds[0]);
  expect.soft(counts.filter(id => id === a.id)).toHaveLength(0);
  expect(getUI().analytics?.individualId).toBe(b.id);
});

test('a column that gains values during editing cannot change type', () => {
  const id = store.addCustomColumn({name:'Reference',type:'text'});
  mount(h(TrackerColumnsSection));
  click('[aria-label="Edit Reference"]');
  click('[aria-label="Column type"] button:nth-of-type(2)');
  const p = store.data.proposals[0];
  act(() => remote.onOps([{c:'proposals', id:p.id, v:{...p,custom:{...p.custom,[id]:'RFQ-A'}}}]));
  click('.modal-foot .btn-primary');
  expect(store.customColumns.find(c=>c.id===id)?.type).toBe('text');
});

test('a double click on Save updates an LTA once', () => {
  const before = store.agreements.length;
  mount(h(Ltas));
  click('tbody tr');
  const button = el('.modal-foot .btn-primary');
  act(() => button.click());
  tick(80);
  if (button.isConnected && !button.closest('[inert]')) act(() => button.click());
  expect(store.agreements).toHaveLength(before);
});

test('Price agreements filter to LTAs, and a 12-month term locks the LTA toggle on', () => {
  mount(h(Ltas));
  expect(el('h1').textContent).toBe('Price agreements');
  const all = document.querySelectorAll('tbody tr').length;
  const lta = [...document.querySelectorAll<HTMLElement>('.seg button, [role=radio]')].find((b) => b.textContent === 'LTAs')!;
  act(() => lta.click());
  const ltas = document.querySelectorAll('tbody tr').length;
  expect(ltas).toBeGreaterThan(0);
  expect(ltas).toBeLessThan(all);
  const long = store.agreements.find((a) => a.expiresDate === null)!;
  mount(h(LtaEditor, { open: true, agreement: long, onClose() {} }));
  const toggle = el('.lta-toggle-row input');
  expect((toggle as HTMLInputElement).checked).toBe(true);
  expect((toggle as HTMLInputElement).disabled).toBe(true);
});

test('Alternate sources list each part with its suppliers', () => {
  mount(h(Sources));
  expect(el('h1').textContent).toBe('Alternate sources');
  expect(document.querySelectorAll('.source-group').length).toBeGreaterThan(0);
  expect(document.querySelectorAll('.source-row').length).toBe(store.sources.length);
});

test('Overview switches between the team and one person', () => {
  const person = store.data.employees.find((e) => e.active && store.data.proposals.some((p) => p.assigneeId === e.id && p.status === 'active'))!;
  const team = store.data.proposals.filter((p) => p.status === 'active').length;
  const theirs = store.data.proposals.filter((p) => p.status === 'active' && p.assigneeId === person.id).length;
  setUI({ route: { path: ['overview'], query: new URLSearchParams() } });
  mount(h(Overview));
  const active = () => el('.kpi .kpi-value').textContent;
  expect(active()).toBe(String(team));
  expect(document.querySelector('.overview-person')).toBeNull();
  expect(document.body.textContent).toContain('Team workload');
  act(() => setUI({ route: { path: ['overview'], query: new URLSearchParams({ view: 'individual', employee: person.id }) } }));
  expect(active()).toBe(String(theirs));
  expect((el('.overview-person') as HTMLSelectElement).value).toBe(person.id);
  expect(document.body.textContent).toContain('Action items');
  expect(document.body.textContent).not.toContain('Team workload');
});
