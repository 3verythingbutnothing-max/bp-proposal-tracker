import { mergeRecord, same } from '../domain/merge';
import type { AppData } from '../domain/types';

/**
 * Data access interface. UI components never touch browser storage directly; the store talks
 * to a `DataRepository`. Phase One ships `IndexedDbRepository` (browser-local, single user).
 * A future centralized backend (e.g. an approved SQL Server / Dataverse API) implements the
 * same interface — see docs/ARCHITECTURE.md.
 */
export interface DataRepository {
  readonly kind: 'indexeddb' | 'memory' | 'remote';
  readonly label: string;
  load(): Promise<AppData | null>;
  save(data: AppData, changed: ReadonlySet<Collection>): Promise<void>;
  clear(): Promise<void>;
  /** Live repositories: receive other users' changes and connection status. */
  listen?(h: LiveHandlers): void;
  status?(): LiveStatus;
  /** Replace the whole dataset (reset demo, restore backup). Fails, changing nothing, when a shared workspace can't be reached. */
  replace?(data: AppData): Promise<void>;
}

/** A change not yet confirmed by the server, with the version it was based on. */
export interface UnsentOp extends RemoteOp {
  base: unknown | null;
}

/** The offline copy: also keeps unsent changes, so closing the browser doesn't lose them. */
export interface LocalRepository extends DataRepository {
  /** Replace this tab's unsent changes, dropping the lists named in `taken`. */
  saveUnsent(tab: string, ops: UnsentOp[], taken?: string[]): Promise<void>;
  /** Unsent changes left by tabs that are no longer open. */
  loadUnsent(isOpen: (tab: string) => boolean): Promise<{ tabs: string[]; ops: UnsentOp[] }>;
}

export type Collection = keyof AppData;
const COLLECTIONS: Collection[] = ['employees', 'categories', 'tags', 'proposals', 'tasks', 'agreements', 'sources', 'scoringVersions', 'settings', 'meta'];

/** `live` connected · `connecting` first attempt or reconnecting · `offline` server unreachable · `local` browser-only build. */
export type LiveStatus = 'live' | 'connecting' | 'offline' | 'local';

/** One record change. `v: null` deletes. Settings and meta use id `_`. */
export interface RemoteOp {
  c: Collection;
  id: string;
  v: unknown | null;
}

export interface LiveHandlers {
  /** Called before other people's changes are combined with this browser's: save anything still waiting. */
  beforeRemote(): void;
  onOps(ops: RemoteOp[]): void;
  onReplace(data: AppData): void;
  onStatus(s: LiveStatus): void;
  onPresence?(n: number): void;
}

const UNSENT = 'unsent:';
const DB_NAME = 'bp-proposal-tracker';
const DB_VERSION = 4;
const KEYED: Record<string, string> = {
  employees: 'id',
  categories: 'id',
  tags: 'id',
  proposals: 'id',
  tasks: 'id',
  agreements: 'id',
  sources: 'id',
  scoringVersions: 'version',
};

const storeOf = (c: Collection) => (c in KEYED ? c : 'kv');

/** The records of a collection by key. Settings and meta are one record each, kept under their own name. */
function recordsOf(data: AppData, c: Collection): Map<IDBValidKey, unknown> {
  if (!(c in KEYED)) return new Map(data[c] == null ? [] : [[c, data[c]]]);
  return new Map(((data[c] ?? []) as unknown as Record<string, IDBValidKey>[]).map((x) => [x[KEYED[c]], x]));
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export class IndexedDbRepository implements LocalRepository {
  readonly kind = 'indexeddb' as const;
  readonly label = 'This browser (IndexedDB)';
  private dbp: Promise<IDBDatabase> | null = null;
  /** What this tab last read or wrote, by collection and record. Records never change in place, so comparing objects finds the edits. */
  private known = new Map<Collection, Map<IDBValidKey, unknown>>();

  constructor(private factory: IDBFactory = globalThis.indexedDB) {}

  private db(): Promise<IDBDatabase> {
    if (!this.dbp) {
      this.dbp = new Promise((resolve, reject) => {
        const open = this.factory.open(DB_NAME, DB_VERSION);
        open.onupgradeneeded = () => {
          const db = open.result;
          for (const [name, keyPath] of Object.entries(KEYED)) {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
          }
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
        open.onblocked = () => reject(new Error('Storage is blocked by another open tab.'));
      });
    }
    return this.dbp;
  }

  async load(): Promise<AppData | null> {
    const db = await this.db();
    const tx = db.transaction([...Object.keys(KEYED), 'kv'], 'readonly');
    const [employees, categories, tags, proposals, tasks, agreements, sources, scoringVersions, settings, meta] = await Promise.all([
      req(tx.objectStore('employees').getAll()),
      req(tx.objectStore('categories').getAll()),
      req(tx.objectStore('tags').getAll()),
      req(tx.objectStore('proposals').getAll()),
      req(tx.objectStore('tasks').getAll()),
      req(tx.objectStore('agreements').getAll()),
      req(tx.objectStore('sources').getAll()),
      req(tx.objectStore('scoringVersions').getAll()),
      req(tx.objectStore('kv').get('settings')),
      req(tx.objectStore('kv').get('meta')),
    ]);
    this.known.clear();
    if (!meta || !settings || !proposals) return null;
    const data = { employees, categories, tags, proposals, tasks, agreements, sources, scoringVersions, settings, meta } as AppData;
    for (const c of COLLECTIONS) this.known.set(c, recordsOf(data, c));
    return data;
  }

  /**
   * Writes only the records that changed, combined with what another tab of this browser may have
   * saved to them, so an edit stays quick with thousands of proposals and tabs don't undo each other.
   */
  async save(data: AppData, changed: ReadonlySet<Collection>): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([...new Set([...changed].map(storeOf))], 'readwrite');
    for (const c of changed) {
      const now = recordsOf(data, c);
      const was = this.known.get(c);
      this.known.set(c, now);
      const store = tx.objectStore(storeOf(c));
      const write = (key: IDBValidKey, v: unknown) => (v == null ? store.delete(key) : c in KEYED ? store.put(v) : store.put(v, key));
      if (!was) {
        if (c in KEYED) store.clear();
        for (const [key, v] of now) write(key, v);
        continue;
      }
      for (const key of new Set([...was.keys(), ...now.keys()])) {
        const [before, mine] = [was.get(key) ?? null, now.get(key) ?? null];
        if (before === mine) continue;
        const stored = store.get(key);
        stored.onsuccess = () => {
          const theirs = stored.result ?? null;
          const next = theirs == null ? mine : mergeRecord(before, mine, theirs);
          if (!same(next, theirs)) write(key, next);
        };
      }
    }
    await this.finish(tx, changed);
  }

  async replace(data: AppData): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([...Object.keys(KEYED), 'kv'], 'readwrite');
    for (const c of COLLECTIONS) {
      const store = tx.objectStore(storeOf(c));
      const now = recordsOf(data, c);
      this.known.set(c, now);
      if (c in KEYED) store.clear();
      for (const [key, v] of now) c in KEYED ? store.put(v) : store.put(v, key);
    }
    await this.finish(tx, COLLECTIONS);
  }

  /** After a failed write we no longer know what is stored, so the next save writes those collections in full. */
  private async finish(tx: IDBTransaction, collections: Iterable<Collection>) {
    try {
      await done(tx);
    } catch (e) {
      for (const c of collections) this.known.delete(c);
      throw e;
    }
  }

  async saveUnsent(tab: string, ops: UnsentOp[], taken: string[] = []): Promise<void> {
    const db = await this.db();
    const tx = db.transaction('kv', 'readwrite');
    const kv = tx.objectStore('kv');
    if (ops.length) kv.put(ops, UNSENT + tab);
    else kv.delete(UNSENT + tab);
    for (const t of taken) kv.delete(UNSENT + t);
    await done(tx);
  }

  async loadUnsent(isOpen: (tab: string) => boolean) {
    const db = await this.db();
    const kv = db.transaction('kv', 'readonly').objectStore('kv');
    const range = IDBKeyRange.bound(UNSENT, `${UNSENT}\uffff`);
    const [keys, lists] = await Promise.all([req(kv.getAllKeys(range)), req(kv.getAll(range) as IDBRequest<UnsentOp[][]>)]);
    const closed = keys.map((k, i) => ({ tab: String(k).slice(UNSENT.length), ops: lists[i] })).filter((x) => !isOpen(x.tab));
    return { tabs: closed.map((x) => x.tab), ops: closed.flatMap((x) => x.ops) };
  }

  async clear(): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([...Object.keys(KEYED), 'kv'], 'readwrite');
    this.known.clear();
    for (const name of [...Object.keys(KEYED), 'kv']) tx.objectStore(name).clear();
    await done(tx);
  }
}

/** Non-persistent fallback (private browsing modes that block IndexedDB, and tests). */
export class MemoryRepository implements LocalRepository {
  readonly kind = 'memory' as const;
  readonly label = 'Memory only (not saved)';
  private data: AppData | null = null;
  async load() {
    return this.data ? structuredClone(this.data) : null;
  }
  async save(data: AppData) {
    this.data = structuredClone(data);
  }
  private unsent = new Map<string, UnsentOp[]>();
  async saveUnsent(tab: string, ops: UnsentOp[], taken: string[] = []) {
    for (const t of taken) this.unsent.delete(t);
    if (ops.length) this.unsent.set(tab, structuredClone(ops));
    else this.unsent.delete(tab);
  }
  async loadUnsent(isOpen: (tab: string) => boolean) {
    const closed = [...this.unsent].filter(([tab]) => !isOpen(tab));
    return { tabs: closed.map(([tab]) => tab), ops: structuredClone(closed.flatMap(([, ops]) => ops)) };
  }
  async clear() {
    this.data = null;
    this.unsent.clear();
  }
}

async function openLocal(): Promise<LocalRepository> {
  try {
    if (!globalThis.indexedDB) throw new Error('IndexedDB unavailable');
    const repo = new IndexedDbRepository();
    await repo.load(); // probe
    return repo;
  } catch {
    return new MemoryRepository();
  }
}

/**
 * With a sync server configured (VITE_SYNC_URL at build time) everyone shares one live dataset;
 * this browser's IndexedDB is kept as an offline cache. Without one, data stays in this browser.
 */
export async function openRepository(): Promise<DataRepository> {
  const local = await openLocal();
  const url = (import.meta.env?.VITE_SYNC_URL as string | undefined)?.replace(/\/$/, '');
  if (!url) return local;
  const { SyncRepository } = await import('./sync');
  return new SyncRepository(url, local);
}

export { COLLECTIONS };
