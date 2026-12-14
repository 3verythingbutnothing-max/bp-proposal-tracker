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
  /** Replace the whole shared dataset (reset demo, restore backup). Fails, changing nothing, when the server can't be reached. */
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
const COLLECTIONS: Collection[] = ['employees', 'categories', 'tags', 'proposals', 'tasks', 'agreements', 'scoringVersions', 'settings', 'meta'];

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
const DB_VERSION = 3;
const KEYED: Record<string, string> = {
  employees: 'id',
  categories: 'id',
  tags: 'id',
  proposals: 'id',
  tasks: 'id',
  agreements: 'id',
  scoringVersions: 'version',
};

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
    const [employees, categories, tags, proposals, tasks, agreements, scoringVersions, settings, meta] = await Promise.all([
      req(tx.objectStore('employees').getAll()),
      req(tx.objectStore('categories').getAll()),
      req(tx.objectStore('tags').getAll()),
      req(tx.objectStore('proposals').getAll()),
      req(tx.objectStore('tasks').getAll()),
      req(tx.objectStore('agreements').getAll()),
      req(tx.objectStore('scoringVersions').getAll()),
      req(tx.objectStore('kv').get('settings')),
      req(tx.objectStore('kv').get('meta')),
    ]);
    if (!meta || !settings || !proposals) return null;
    return { employees, categories, tags, proposals, tasks, agreements, scoringVersions, settings, meta } as AppData;
  }

  async save(data: AppData, changed: ReadonlySet<Collection>): Promise<void> {
    const db = await this.db();
    const names = [...changed].map((c) => (c in KEYED ? c : 'kv'));
    const tx = db.transaction([...new Set(names)], 'readwrite');
    for (const c of changed) {
      if (c in KEYED) {
        const store = tx.objectStore(c);
        store.clear();
        for (const item of data[c] as unknown as object[]) store.put(item);
      } else {
        tx.objectStore('kv').put(data[c], c);
      }
    }
    await done(tx);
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
