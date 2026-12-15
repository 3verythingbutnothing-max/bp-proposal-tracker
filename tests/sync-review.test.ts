/** Rare timing in the live sync, and two tabs of a browser-only workspace. */
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IndexedDbRepository, MemoryRepository } from '../src/data/repository';
import { generateSeed } from '../src/data/seed';
import { SyncRepository } from '../src/data/sync';
import { computeComplexity } from '../src/domain/scoring';
import { Store } from '../src/state/store';
import { FakeServer, serve } from './fakeServer';

const seed = generateSeed('2026-12-14');
const id = seed.proposals.find(p => p.status === 'active')!.id;
const tick = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
let server: FakeServer;
const saved = (key: string) => server.data().proposals.find(p => p.id === key);
async function browser() {
  const s = new Store();
  await s.init(new SyncRepository('http://sync.test', new MemoryRepository()));
  await tick(10);
  return s;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  server = serve(new FakeServer(seed));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([300, 2000])('a second local tab preserves an unrelated edit at %i rows', async n => {
  const db = new IDBFactory();
  const cache = new IndexedDbRepository(db);
  const proposals = Array.from({ length: n }, (_, i) => ({ ...seed.proposals[i % seed.proposals.length], id: 'x' + i }));
  await cache.save({ ...seed, proposals }, new Set(['meta', 'settings', 'proposals', 'employees', 'categories', 'scoringVersions']));
  const a = new Store(), b = new Store();
  await a.init(cache);
  await b.init(new IndexedDbRepository(db));
  a.addNote('x0', 'note from A');
  await a.flush();
  const note = async () => (await cache.load())!.proposals[0].notes.at(-1)?.text;
  expect(await note()).toBe('note from A');
  const put = vi.spyOn(IDBObjectStore.prototype, 'put');
  b.updateProposal('x1', { partNumber: 'B' });
  const done = b.flush();
  await done;
  expect(put.mock.calls.length).toBe(1);
  expect(await note()).toBe('note from A');
});

it('a change during socket reconnect keeps the other tab’s saved note', async () => {
  const a = await browser(), b = await browser();
  const [sa, sb] = [...server.sockets];
  sa.close();
  b.addNote(id, 'saved by B');
  await tick(300);
  expect(saved(id)?.notes.at(-1)?.text).toBe('saved by B');
  sb.close();
  a.updateProposal(id, { partNumber: 'A' });
  await tick(20000);
  expect([a, b].map(s => s.getState().live)).toEqual(['live', 'live']);
  expect(saved(id)?.partNumber).toBe('A');
  expect(saved(id)?.notes.at(-1)?.text).toBe('saved by B');
});

it.each(['delete', 'bulk'])('Undo before the delayed echo of %s sticks', async action => {
  const a = await browser();
  [...server.sockets][0].lag = 1200;
  if (action === 'delete') a.deleteProposal(id);
  else a.completeProposals(seed.proposals.filter(p => p.status === 'active').slice(0, 3).map(p => p.id));
  await tick(400);
  a.undoLatest()();
  expect(a.get(id)?.status).toBe('active');
  await tick(10000);
  expect(saved(id)?.status).toBe('active');
});

it('a bulk change too large for one message still reaches everyone, along with an overlapping note', async () => {
  const p = seed.proposals.find(p => p.status === 'completed' && p.complexitySnapshot)!;
  const proposals = Array.from({ length: 350 }, (_, i) => ({ ...p, id: 'p' + i, tagIds: [] }));
  server.load({ ...seed, proposals });
  const a = await browser(), b = await browser();
  const tell = server.tell.bind(server);
  const sizes: number[] = [];
  server.tell = msg => {
    sizes.push(JSON.stringify(msg).length);
    tell(msg);
  };
  for (const socket of server.sockets) socket.lag = 1000;
  const tag = a.data.tags.find(t => !t.archived && t.id !== 'tag-refresh')!.id;
  a.bulkUpdate(proposals.map(x => x.id), () => ({ tagIds: [tag] }), 'Tag all');
  await tick(300);
  expect(sizes.reduce((x, y) => x + y, 0)).toBeGreaterThan(512 * 1024);
  expect(Math.max(...sizes)).toBeLessThan(512 * 1024);
  b.addNote('p0', 'new note');
  await tick(15000);
  expect(saved('p0')?.notes.at(-1)?.text).toBe('new note');
  expect(server.data().proposals.filter(x => x.tagIds.includes(tag))).toHaveLength(350);
});

it('a note in flight during restore keeps the part number from the backup', async () => {
  const a = await browser(), b = await browser();
  const release = server.gate('/api/ops');
  a.addNote(id, 'during restore');
  await tick(350);
  await b.replaceAll({ ...seed, proposals: seed.proposals.map(p => p.id === id ? { ...p, partNumber: 'from backup' } : p) });
  await tick();
  expect(b.get(id)?.partNumber).toBe('from backup');
  release();
  await tick(10000);
  expect(saved(id)?.partNumber).toBe('from backup');
});

it('removing a proposal type cannot orphan a concurrent proposal', async () => {
  const a = await browser(), b = await browser();
  const category = a.addCategory({ name: 'Kits', color: '#334455' });
  await tick();
  const pid = b.createProposal({ bpNumber: '1234', category, assigneeId: b.data.employees[0].id });
  a.removeCategory(category);
  await tick(10000);
  expect(saved(pid)?.category).toBe(category);
  expect(server.data().categories.some(c => c.id === category)).toBe(true);
});

it('the merged complexity snapshot matches its own breakdown', async () => {
  const a = await browser(), b = await browser();
  const p = a.get('p-0001')!;
  const c = p.complexity;
  a.scoreProposal(p.id, { ...c, scores: { ...c.scores, supplier: 5 } });
  b.scoreProposal(p.id, { ...c, scores: { ...c.scores, obsolescence: 5 } });
  await tick(10000);
  const q = saved(p.id)!;
  expect(q.complexitySnapshot?.scores).toMatchObject({ supplier: 5, obsolescence: 5 });
  const result = computeComplexity(q.complexity, a.activeConfig, a.data.categories.find(x => x.id === q.category));
  expect(q.complexitySnapshot?.base).toBe(result.base);
});

it('a legacy person name settles after saving the LTA', async () => {
  const a = await browser();
  [...server.sockets][0].lag = 100; // bound the number of echoes in the test
  const x = a.agreements[0];
  a.saveAgreement({ ...x, owner: { employeeId: null, name: 'Morgan R. (Supply Chain)', role: 'scpm' } }, x);
  await tick(2000);
  const posts = server.posts;
  await tick(3000);
  expect(server.posts).toBe(posts);
});
