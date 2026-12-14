import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRepository, type RemoteOp } from '../src/data/repository';
import { generateSeed } from '../src/data/seed';
import { SyncRepository } from '../src/data/sync';
import { store } from '../src/state/store';
import { FakeServer, serve } from './fakeServer';
import type { AppData, Settings } from '../src/domain/types';

/** A shared workspace saved before custom columns and update notes existed. */
function oldServerData(): AppData {
  const d = structuredClone(generateSeed('2026-12-08'));
  const s = d.settings as Partial<Settings>;
  delete s.customColumns;
  delete s.updateNotes;
  // Saved before LTAs existed: no agreements, no sample flag.
  delete (d as Partial<AppData>).agreements;
  delete d.meta.ltaSamples;
  return d;
}

let server: FakeServer;
const posted = () => server.received;

beforeEach(async () => {
  server = serve(new FakeServer(oldServerData()));
  await store.init(new SyncRepository('http://sync.test', new MemoryRepository()));
  await vi.waitFor(() => expect(store.getState().live).toBe('live'));
});
afterEach(() => vi.unstubAllGlobals());

/** A save from someone else, in a browser that doesn't say what it was based on. */
const arrive = (op: RemoteOp) => {
  server.store([op], 'someone-else');
  return new Promise((r) => setTimeout(r, 0));
};
const receive = (settings: Partial<Settings>) => arrive({ c: 'settings', id: '_', v: settings });

describe('live settings on a workspace saved by an older version', async () => {
  it('applies a column and a note added by someone else, and later edits keep them', async () => {
    expect(store.updateNotes.map((n) => n.version)).toEqual(['v0.3', 'v0.2', 'v0.1']);
    const col = { id: 'col-x', name: 'Customer', type: 'text' as const, options: [], categories: [], createdAt: '' };
    const note = { id: 'note-x', version: 'v0.2', date: '2026-12-09', title: '', body: 'Hi', author: 'Emily' };
    await receive({ ...store.data.settings, customColumns: [col], updateNotes: [note] });
    expect(store.customColumns).toEqual([col]);
    expect(store.updateNotes).toEqual([note]);

    store.updateSettings({ density: 'compact' });
    await store.flush();
    const sent = posted().filter((o) => o.c === 'settings').at(-1)!.v as Settings;
    expect(sent.customColumns).toEqual([col]);
    expect(sent.updateNotes).toEqual([note]);
  });

  it('keeps accepting changes after a message from a browser still on the old version', async () => {
    const old = { ...store.data.settings, density: 'compact' } as Partial<Settings>;
    delete old.customColumns;
    delete old.updateNotes;
    await receive(old);
    await receive({ ...store.data.settings, density: 'comfortable' });
    expect(store.data.settings.density).toBe('comfortable');
  });
});

describe('LTAs on a workspace saved before they existed', () => {
  it('the first browser adds the samples once and sends them; LTAs from others arrive live', async () => {
    await store.flush();
    const sent = posted().filter((o) => o.c === 'agreements');
    expect(sent.length).toBe(store.agreements.length);
    expect(sent.length).toBeGreaterThan(20);
    expect((posted().filter((o) => o.c === 'meta').at(-1)!.v as AppData['meta']).ltaSamples).toBe(true);
    const theirs = { ...store.agreements[0], id: 'lta-x', supplier: 'From someone else' };
    await arrive({ c: 'agreements', id: 'lta-x', v: theirs });
    expect(store.agreements.find((a) => a.id === 'lta-x')?.supplier).toBe('From someone else');
  });
});
