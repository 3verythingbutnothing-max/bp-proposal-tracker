import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRepository } from '../src/data/repository';
import { generateSeed } from '../src/data/seed';
import { SyncRepository } from '../src/data/sync';
import { store } from '../src/state/store';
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

class FakeSocket {
  static last: FakeSocket;
  readyState = 1;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  constructor() {
    FakeSocket.last = this;
  }
  send() {}
  close() {}
}

const posted: { c: string; v: unknown }[] = [];

beforeEach(async () => {
  posted.length = 0;
  const server = oldServerData();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/ops')) posted.push(...JSON.parse(String(init?.body)).ops);
    return { status: 200, json: async () => (String(url).endsWith('/api/state') ? { data: structuredClone(server) } : { ok: true }) };
  });
  await store.init(new SyncRepository('http://sync.test', new MemoryRepository()));
});
afterEach(() => vi.unstubAllGlobals());

const receive = (settings: Partial<Settings>) => FakeSocket.last.onmessage!({ data: JSON.stringify({ t: 'ops', from: 'someone-else', ops: [{ c: 'settings', id: '_', v: settings }] }) });

describe('live settings on a workspace saved by an older version', () => {
  it('applies a column and a note added by someone else, and later edits keep them', async () => {
    expect(store.updateNotes.map((n) => n.version)).toEqual(['v0.3', 'v0.2', 'v0.1']);
    const col = { id: 'col-x', name: 'Customer', type: 'text' as const, options: [], categories: [], createdAt: '' };
    const note = { id: 'note-x', version: 'v0.2', date: '2026-12-09', title: '', body: 'Hi', author: 'Emily' };
    receive({ ...store.data.settings, customColumns: [col], updateNotes: [note] });
    expect(store.customColumns).toEqual([col]);
    expect(store.updateNotes).toEqual([note]);

    store.updateSettings({ density: 'compact' });
    await store.flush();
    const sent = posted.filter((o) => o.c === 'settings').at(-1)!.v as Settings;
    expect(sent.customColumns).toEqual([col]);
    expect(sent.updateNotes).toEqual([note]);
  });

  it('keeps accepting changes after a message from a browser still on the old version', () => {
    const old = { ...store.data.settings, density: 'compact' } as Partial<Settings>;
    delete old.customColumns;
    delete old.updateNotes;
    receive(old);
    receive({ ...store.data.settings, density: 'comfortable' });
    expect(store.data.settings.density).toBe('comfortable');
  });
});

describe('LTAs on a workspace saved before they existed', () => {
  it('the first browser adds the samples once and sends them; LTAs from others arrive live', async () => {
    await store.flush();
    const sent = posted.filter((o) => o.c === 'agreements');
    expect(sent.length).toBe(store.agreements.length);
    expect(sent.length).toBeGreaterThan(20);
    expect((posted.filter((o) => o.c === 'meta').at(-1)!.v as AppData['meta']).ltaSamples).toBe(true);
    const theirs = { ...store.agreements[0], id: 'lta-x', supplier: 'From someone else' };
    FakeSocket.last.onmessage!({ data: JSON.stringify({ t: 'ops', from: 'someone-else', ops: [{ c: 'agreements', id: 'lta-x', v: theirs }] }) });
    expect(store.agreements.find((a) => a.id === 'lta-x')?.supplier).toBe('From someone else');
  });
});
