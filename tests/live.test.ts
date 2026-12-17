import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { generateSeed } from '../src/data/seed';
import { SyncRepository } from '../src/data/sync';
import { todayISO } from '../src/domain/dates';
import { ltaGoalOf, withTarget } from '../src/domain/goals';
import type { AppData } from '../src/domain/types';
import { Store } from '../src/state/store';
import { FakeServer, serve } from './fakeServer';

let server: FakeServer;

const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
async function browser(cache = new MemoryRepository()) {
  const s = new Store();
  const ready = s.init(new SyncRepository('http://sync.test', cache));
  await settle(50);
  await ready;
  return s;
}

/** Every browser and the server hold the same thing. */
function agree(...stores: Store[]) {
  const sort = (d: AppData) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? [...v].sort((a, b) => String(a.id ?? a.version).localeCompare(String(b.id ?? b.version))) : v]));
  for (const s of stores) expect(sort(s.data)).toEqual(sort(server.data()));
}

let id: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  server = serve(new FakeServer(generateSeed(todayISO())));
  id = server.data().proposals.find((p) => p.status === 'active')!.id;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('two browsers', () => {
  it('see each other’s changes', async () => {
    const [a, b] = [await browser(), await browser()];
    a.updateProposal(id, { partNumber: 'A-1' });
    b.createTask({ title: 'Call supplier', assigneeId: b.data.employees[0].id });
    await settle();
    expect(b.get(id)!.partNumber).toBe('A-1');
    agree(a, b);
  });

  it('both keep their work when they change different parts of one proposal at the same moment', async () => {
    const [a, b] = [await browser(), await browser()];
    a.updateProposal(id, { partNumber: 'A-1' });
    b.updateProposal(id, { dueDate: '2030-01-02' });
    b.addNote(id, 'from b');
    await settle(3000);
    for (const s of [a, b]) expect(s.get(id)).toMatchObject({ partNumber: 'A-1', dueDate: '2030-01-02' });
    expect(a.get(id)!.notes.some((n) => n.text === 'from b')).toBe(true);
    agree(a, b);
  });

  it('end up with the same value when they change the same thing at the same moment', async () => {
    const [a, b] = [await browser(), await browser()];
    const open = server.gate('reply');
    a.updateProposal(id, { partNumber: 'A-1' });
    b.updateProposal(id, { partNumber: 'B-1' });
    await settle();
    open();
    await settle(5000);
    expect(a.get(id)!.partNumber).toBe(b.get(id)!.partNumber);
    agree(a, b);
    const posts = server.posts;
    await settle(60000);
    expect(server.posts).toBe(posts); // and they stop talking about it
  });

  it('undo takes back only its own change', async () => {
    const [a, b] = [await browser(), await browser()];
    const part = a.get(id)!.partNumber;
    a.updateProposal(id, { partNumber: 'A-1' });
    const undo = a.undoLatest();
    await settle();
    b.addNote(id, 'keep me');
    b.updateProposal(id, { dueDate: '2030-01-02' });
    await settle();
    undo();
    await settle();
    expect(b.get(id)).toMatchObject({ partNumber: part, dueDate: '2030-01-02' });
    expect(b.get(id)!.notes.some((n) => n.text === 'keep me')).toBe(true);
    agree(a, b);
  });

  it('undoing a goal or a column change keeps what someone else changed since', async () => {
    const [a, b] = [await browser(), await browser()];
    const year = Number(todayISO().slice(0, 4));
    const before = ltaGoalOf(a.data.settings);
    const after = withTarget(before, year, 20, year);
    a.saveGoal(after, before);
    const layout = a.columnLayout('spares');
    const hidden = { ...layout, hidden: ['part'] };
    a.setColumnLayout('spares', hidden);
    await settle();
    b.saveGoal({ ...ltaGoalOf(b.data.settings), name: 'Agreements' });
    b.setColumnLayout('spares', { ...b.columnLayout('spares'), labels: { due: 'Need by' } });
    await settle();
    a.revertGoal(before, after);
    a.revertColumnLayout('spares', layout, hidden);
    await settle();
    expect(ltaGoalOf(b.data.settings)).toMatchObject({ name: 'Agreements', yearTargets: before.yearTargets });
    expect(b.columnLayout('spares')).toMatchObject({ hidden: [], labels: { due: 'Need by' } });
    agree(a, b);
  });

  it('a form left open saves only what was changed in it', async () => {
    const [a, b] = [await browser(), await browser()];
    const opened = a.agreements[0];
    b.saveAgreement({ ...opened, notes: 'b was here' }, opened);
    await settle();
    a.saveAgreement({ ...opened, supplier: 'New name' }, opened);
    await settle();
    expect(b.agreements.find((x) => x.id === opened.id)).toMatchObject({ supplier: 'New name', notes: 'b was here' });
    agree(a, b);
  });

  it('a goal someone removed isn’t brought back by an open form', async () => {
    const [a, b] = [await browser(), await browser()];
    const goalId = a.saveGoal({ name: 'OTD', metric: 'onTime', target: 95, yearTargets: {}, year: null, categoryIds: [], individual: false, personTargets: {} })!;
    const opened = a.goals.find((g) => g.id === goalId)!;
    await settle();
    b.removeGoal(goalId);
    await settle();
    expect(a.saveGoal({ ...opened, name: 'Late' }, opened)).toBeNull();
    expect(a.goals.some((g) => g.id === goalId)).toBe(false);
  });
});

describe('a bad connection', () => {
  it('an edit made right before someone else’s arrives is kept', async () => {
    const [a, b] = [await browser(), await browser()];
    b.updateProposal(id, { dueDate: '2030-01-02' });
    await settle(240);
    a.updateProposal(id, { partNumber: 'A-1' }); // not saved yet when b's change arrives
    await settle(3000);
    expect(a.get(id)).toMatchObject({ partNumber: 'A-1', dueDate: '2030-01-02' });
    agree(a, b);
  });

  it('a change that reaches us only after our own later save isn’t lost', async () => {
    const [a, b] = [await browser(), await browser()];
    [...server.sockets][0].lag = 2000;
    b.updateProposal(id, { dueDate: '2030-01-02' });
    b.addNote(id, 'first');
    await settle(400);
    b.addNote(id, 'second');
    await settle(400);
    a.updateProposal(id, { partNumber: 'A-1' }); // saved on top of b's change without having seen it
    await settle(10000);
    for (const s of [a, b]) {
      expect(s.get(id)).toMatchObject({ partNumber: 'A-1', dueDate: '2030-01-02' });
      expect(s.get(id)!.notes.map((n) => n.text)).toEqual(expect.arrayContaining(['first', 'second']));
    }
    agree(a, b);
  });

  it('reconnecting keeps edits from both sides', async () => {
    const [a, b] = [await browser(), await browser()];
    const [sa] = [...server.sockets];
    server.sockets.delete(sa);
    server.down = true;
    sa.close();
    a.updateProposal(id, { partNumber: 'offline' });
    await settle(500);
    server.down = false;
    b.updateProposal(id, { dueDate: '2030-01-02' });
    await settle(40000);
    expect(a.getState().live).toBe('live');
    for (const s of [a, b]) expect(s.get(id)).toMatchObject({ partNumber: 'offline', dueDate: '2030-01-02' });
    agree(a, b);
  });

  it('an edit made while the data is being downloaded again survives', async () => {
    const a = await browser();
    server.cut();
    await settle(1500);
    const open = server.gate('/api/state');
    server.down = false;
    await settle(40000);
    a.updateProposal(id, { partNumber: 'during' });
    await settle(500);
    open();
    await settle(5000);
    expect(a.get(id)!.partNumber).toBe('during');
    agree(a);
  });

  it('a failed save with the live connection still open is sent again', async () => {
    const a = await browser();
    server.down = true; // requests fail, the socket stays open
    a.updateProposal(id, { partNumber: 'A-1' });
    await settle(500);
    expect(a.getState().live).toBe('offline');
    server.down = false;
    await settle(40000);
    expect(a.getState().live).toBe('live');
    agree(a);
  });

  it('closing the browser while offline loses nothing', async () => {
    const cache = new MemoryRepository();
    const b = await browser();
    const a = await browser(cache);
    server.cut();
    a.updateProposal(id, { partNumber: 'offline' });
    const task = a.createTask({ title: 'Offline task', assigneeId: a.data.employees[0].id });
    await settle(500);
    server.down = false;
    await settle(0);
    // `a` is gone; later someone opens the site in that browser again.
    server.sockets.clear();
    const again = await browser(cache);
    await settle(5000);
    expect(again.get(id)!.partNumber).toBe('offline');
    expect(server.records.has(`tasks:${task}`)).toBe(true);
    await settle(40000);
    agree(again, b);
  });

  it('opening the site offline shows the edits that were never sent', async () => {
    const cache = new MemoryRepository();
    const a = await browser(cache);
    server.cut();
    a.updateProposal(id, { partNumber: 'offline' });
    await settle(500);
    const again = await browser(cache);
    expect(again.get(id)!.partNumber).toBe('offline');
    server.down = false;
    await settle(60000);
    agree(again);
  });

  it('a record the server refuses doesn’t hold up the rest', async () => {
    const a = await browser();
    const [bad, good] = a.data.proposals.filter((p) => p.status === 'active');
    server.refuse = (op) => op.id === bad.id;
    a.updateProposal(bad.id, { partNumber: 'refused' });
    a.updateProposal(good.id, { partNumber: 'taken' });
    await settle(5000);
    expect(a.get(good.id)!.partNumber).toBe('taken');
    expect(a.get(bad.id)!.partNumber).toBe(bad.partNumber);
    agree(a);
  });
});

describe('random use', { timeout: 60000 }, () => {
  const runs = Number(import.meta.env.VITE_LIVE_RUNS ?? 4);
  it.each(Array.from({ length: runs }, (_, i) => i + 1))('three browsers with dropped connections always end up the same (%i)', async (seed) => {
    let x = seed * 7919;
    const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n;
    const stores = [await browser(), await browser(), await browser()];
    const ids = stores[0].data.proposals.slice(0, 4).map((p) => p.id);
    const year = Number(todayISO().slice(0, 4));
    let gates: (() => void)[] = [];
    for (const s of server.sockets) s.lag = rnd(3) * 200;
    for (let i = 0; i < 80; i++) {
      const s = stores[rnd(3)];
      const pid = ids[rnd(ids.length)];
      const tasks = s.data.tasks;
      switch (rnd(14)) {
        case 0: case 1: s.updateProposal(pid, { partNumber: `P${i}` }); break;
        case 2: s.updateProposal(pid, { dueDate: `2030-01-${String(1 + rnd(28)).padStart(2, '0')}` }); break;
        case 3: s.addNote(pid, `note ${i}`); break;
        case 4: s.addChecklistItem(pid, `item ${i}`); break;
        case 5: s.createTask({ title: `Task ${i}`, assigneeId: s.data.employees[0].id }); break;
        case 6: if (tasks.length) s.deleteItems([tasks[rnd(tasks.length)].id]); break;
        case 7: s.undo(); break;
        case 8: s.saveGoal(withTarget(ltaGoalOf(s.data.settings), year + rnd(3), 10 + rnd(20), year)); break;
        case 9: s.setColumnLayout('spares', { ...s.columnLayout('spares'), labels: { due: `Due ${i}` } }); break;
        case 10: s.reorderTags([...s.data.tags].reverse().map((t) => t.id)); break;
        case 11: [...server.sockets][rnd(3)]?.close(); break;
        case 12: gates.push(server.gate(['reply', '/api/ops', '/api/state'][rnd(3)])); break;
        case 13: server.down = !server.down; break;
      }
      if (rnd(3) === 0) await settle([0, 100, 260, 900][rnd(4)]);
      if (rnd(6) === 0) gates = (gates.forEach((open) => open()), []);
    }
    server.down = false;
    gates.forEach((open) => open());
    await settle(120000);
    for (const s of stores) expect(s.getState().live).toBe('live');
    agree(...stores);
    const posts = server.posts;
    await settle(60000);
    expect(server.posts).toBe(posts);
  });

  it.each(Array.from({ length: runs }, (_, i) => i + 1))('no note is ever lost, however slowly changes travel (%i)', async (seed) => {
    let x = seed * 104729;
    const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n;
    const stores = [await browser(), await browser(), await browser()];
    for (const s of server.sockets) s.lag = rnd(4) * 300;
    const ids = stores[0].data.proposals.slice(0, 2).map((p) => p.id);
    let gate: (() => void) | null = null;
    for (let i = 0; i < 60; i++) {
      stores[rnd(3)].addNote(ids[rnd(2)], `note ${i}`);
      if (rnd(8) === 0) gate ??= server.gate(['reply', '/api/ops'][rnd(2)]);
      if (rnd(2)) await settle(rnd(700));
      if (rnd(4) === 0) gate = (gate?.(), null);
    }
    gate?.();
    await settle(60000);
    const notes = ids.flatMap((p) => stores[0].get(p)!.notes.map((n) => n.text));
    expect(Array.from({ length: 60 }, (_, i) => `note ${i}`).filter((n) => !notes.includes(n))).toEqual([]);
    agree(...stores);
    const posts = server.posts;
    await settle(60000);
    expect(server.posts).toBe(posts);
  });
});

describe('reset and restore', () => {
  it('reach everyone', async () => {
    const [a, b] = [await browser(), await browser()];
    b.updateProposal(id, { partNumber: 'before' });
    await settle();
    const p = a.resetDemo();
    await settle(3000);
    await p;
    expect(b.get(id)?.partNumber).not.toBe('before');
    agree(a, b);
    b.createTask({ title: 'After', assigneeId: b.data.employees[0].id });
    await settle();
    agree(a, b);
  });

  it('change nothing and say so when the server can’t be reached', async () => {
    const a = await browser();
    const count = a.data.proposals.length;
    server.down = true;
    const result = a.replaceAll({ ...a.data, proposals: [] }).then(() => 'ok', () => 'failed');
    await settle(1000);
    expect(await result).toBe('failed');
    expect(a.data.proposals).toHaveLength(count);
  });
});
