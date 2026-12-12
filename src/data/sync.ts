import { normalizeAgreement, normalizeData, normalizeProposal, normalizeSettings } from '../domain/normalize';
import type { Agreement, AppData, Proposal, Settings } from '../domain/types';
import type { Collection, DataRepository, LiveHandlers, LiveStatus, RemoteOp } from './repository';

/**
 * Shared, live data for the whole team.
 *
 *   • Load: GET /api/state (the whole dataset). If the server is empty, the first browser seeds it.
 *   • Save: the store's changed collections are diffed record by record against the last state
 *     agreed with the server, and only the changed records are POSTed to /api/ops.
 *   • Live: a WebSocket delivers other people's changes, which the store applies in place.
 *   • Offline: changes queue in memory and the IndexedDB cache keeps working; on reconnect the
 *     queue is sent and the dataset re-synced from the server.
 *
 * Conflicts resolve last-write-wins per record. A record with local edits not yet sent ignores
 * incoming versions until its own edit is sent.
 */

const KEYED: Partial<Record<Collection, string>> = {
  employees: 'id',
  categories: 'id',
  tags: 'id',
  proposals: 'id',
  tasks: 'id',
  agreements: 'id',
  scoringVersions: 'version',
};
const SINGLE: Collection[] = ['settings', 'meta'];
const ALL: Collection[] = ['employees', 'categories', 'tags', 'proposals', 'tasks', 'agreements', 'scoringVersions', 'settings', 'meta'];

const clientId = (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)).slice(0, 12);

/** Normalize incoming records before they are recorded as synced (see domain/normalize). */
function normalizeOp(op: RemoteOp): RemoteOp {
  if (op.v == null) return op;
  if (op.c === 'settings') return { ...op, v: normalizeSettings(op.v as Settings) };
  if (op.c === 'proposals') return { ...op, v: normalizeProposal(op.v as Proposal) };
  if (op.c === 'agreements') return { ...op, v: normalizeAgreement(op.v as Agreement) };
  return op;
}

export class SyncRepository implements DataRepository {
  readonly kind = 'remote' as const;
  readonly label = 'Shared team workspace (live)';
  /** Last version of each record agreed with the server: collection → id → record. */
  private synced = new Map<Collection, Map<string, unknown>>();
  private queue: RemoteOp[] = [];
  private handlers: LiveHandlers | null = null;
  private live: LiveStatus = 'connecting';
  private ws: WebSocket | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private serverEmpty = false;
  /** Loaded from cache while offline: local seed must never overwrite a populated server. */
  private offlineStart = false;
  private sending = false;

  constructor(
    private base: string,
    private cache: DataRepository,
  ) {}

  listen(h: LiveHandlers) {
    this.handlers = h;
  }
  status() {
    return this.live;
  }

  private setStatus(s: LiveStatus) {
    if (s === this.live) return;
    this.live = s;
    this.handlers?.onStatus(s);
  }

  /* ───────────── snapshot bookkeeping ───────────── */

  private setSynced(data: AppData) {
    this.synced.clear();
    for (const c of ALL) {
      const m = new Map<string, unknown>();
      const key = KEYED[c];
      if (key) for (const x of (data[c] as unknown as Record<string, unknown>[]) ?? []) m.set(String(x[key]), x);
      else if (data[c] != null) m.set('_', data[c]);
      this.synced.set(c, m);
    }
  }

  isDirty(c: Collection, id: string, local: unknown): boolean {
    return (this.synced.get(c)?.get(id) ?? undefined) !== local && local !== undefined;
  }

  private diff(data: AppData, changed: ReadonlySet<Collection>): RemoteOp[] {
    const ops: RemoteOp[] = [];
    for (const c of changed) {
      const prev = this.synced.get(c) ?? new Map<string, unknown>();
      const key = KEYED[c];
      if (!key) {
        if (prev.get('_') !== data[c]) {
          ops.push({ c, id: '_', v: data[c] });
          prev.set('_', data[c]);
        }
        this.synced.set(c, prev);
        continue;
      }
      const next = new Map<string, unknown>();
      for (const x of data[c] as unknown as Record<string, unknown>[]) {
        const id = String(x[key]);
        next.set(id, x);
        if (prev.get(id) !== x) ops.push({ c, id, v: x });
      }
      for (const id of prev.keys()) if (!next.has(id)) ops.push({ c, id, v: null });
      this.synced.set(c, next);
    }
    return ops;
  }

  private apply(ops: RemoteOp[]) {
    for (const op of ops) {
      const m = this.synced.get(op.c) ?? new Map<string, unknown>();
      if (op.v == null && !SINGLE.includes(op.c)) m.delete(op.id);
      else m.set(op.id, op.v);
      this.synced.set(op.c, m);
    }
  }

  /* ───────────── HTTP ───────────── */

  private async http<T>(path: string, init?: RequestInit, timeoutMs = 8000): Promise<{ status: number; body: T }> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.base}${path}`, {
        ...init,
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      });
      const body = (await res.json().catch(() => null)) as T;
      return { status: res.status, body };
    } finally {
      clearTimeout(t);
    }
  }

  private async fetchState(): Promise<AppData | null> {
    const { status, body } = await this.http<{ data: AppData | null }>('/api/state', undefined, 10000);
    if (status !== 200) throw new Error(`state ${status}`);
    return body?.data ? normalizeData(body.data) : null;
  }

  /* ───────────── DataRepository ───────────── */

  async load(): Promise<AppData | null> {
    try {
      const data = await this.fetchState();
      this.connect();
      if (data) {
        this.setSynced(data);
        void this.cache.save(data, new Set(ALL)).catch(() => undefined);
        return data;
      }
      this.serverEmpty = true;
      return null;
    } catch {
      // Server unreachable: work from this browser's cache and keep trying to reconnect.
      this.offlineStart = true;
      this.setStatus('offline');
      this.scheduleReconnect();
      const stored = await this.cache.load().catch(() => null);
      const cached = stored ? normalizeData(stored) : null;
      if (cached) this.setSynced(cached);
      return cached;
    }
  }

  async save(data: AppData, changed: ReadonlySet<Collection>): Promise<void> {
    void this.cache.save(data, changed).catch(() => undefined);
    if (this.serverEmpty && changed.size === ALL.length) {
      // First visitor ever: seed the shared workspace (refused if someone else got there first).
      this.serverEmpty = false;
      this.setSynced(data);
      try {
        const { status, body } = await this.http<{ data: AppData }>('/api/init', { method: 'POST', body: JSON.stringify({ data }) }, 20000);
        if (status === 409 && body?.data) {
          const theirs = normalizeData(body.data);
          this.setSynced(theirs);
          this.handlers?.onReplace(theirs);
        }
      } catch {
        this.offlineStart = true;
      }
      return;
    }
    if (this.offlineStart && !this.synced.get('proposals')?.size) {
      // A local seed made while offline is never pushed over the shared data.
      this.setSynced(data);
      return;
    }
    const ops = this.diff(data, changed);
    if (!ops.length) return;
    this.queue.push(...ops);
    await this.send();
  }

  private async send() {
    if (this.sending || !this.queue.length || this.live === 'offline') return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const batch = this.queue.slice(0, 400);
        const { status } = await this.http('/api/ops', { method: 'POST', body: JSON.stringify({ clientId, ops: batch }) }, 15000);
        if (status !== 200) throw new Error(`ops ${status}`);
        this.queue.splice(0, batch.length);
      }
    } catch {
      this.setStatus('offline');
      this.scheduleReconnect();
    } finally {
      this.sending = false;
    }
  }

  async replace(data: AppData): Promise<void> {
    this.setSynced(data);
    this.queue = [];
    void this.cache.clear().then(() => this.cache.save(data, new Set(ALL))).catch(() => undefined);
    await this.http('/api/replace', { method: 'POST', body: JSON.stringify({ clientId, data }) }, 30000).catch(() => undefined);
  }

  async clear(): Promise<void> {
    await this.cache.clear();
  }

  /* ───────────── WebSocket ───────────── */

  private connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    if (this.live !== 'live') this.setStatus('connecting');
    const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/api/ws?client=${clientId}`);
    this.ws = ws;
    let ping: ReturnType<typeof setInterval> | null = null;
    ws.onopen = () => {
      ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 30000);
      const wasOffline = this.offlineStart || this.retry > 0;
      this.retry = 0;
      this.setStatus('live');
      if (wasOffline) void this.resync();
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let msg: { t: string; ops?: RemoteOp[]; from?: string; n?: number };
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.t === 'ops' && msg.ops && msg.from !== clientId) {
        const ops = msg.ops.map(normalizeOp);
        this.handlers?.onOps(ops);
        this.apply(ops);
        // Keep the offline cache current too.
        const touched = new Set(msg.ops.map((o) => o.c));
        void Promise.resolve().then(() => this.cacheFromSynced(touched));
      } else if (msg.t === 'reload' && msg.from !== clientId) {
        void this.resync();
      } else if (msg.t === 'presence' && typeof msg.n === 'number') {
        this.handlers?.onPresence?.(msg.n);
      }
    };
    ws.onclose = () => {
      if (ping) clearInterval(ping);
      if (this.ws !== ws) return;
      this.ws = null;
      this.setStatus(this.retry > 1 ? 'offline' : 'connecting');
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  private cacheFromSynced(touched: Set<Collection>) {
    const data = {} as Record<string, unknown>;
    for (const c of ALL) {
      const m = this.synced.get(c);
      data[c] = KEYED[c] ? [...(m?.values() ?? [])] : m?.get('_');
    }
    void this.cache.save(data as unknown as AppData, touched).catch(() => undefined);
  }

  private scheduleReconnect() {
    if (this.retryTimer) return;
    const delay = Math.min(30000, 1000 * 2 ** this.retry);
    this.retry++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /** After a disconnect: send queued changes, then take the server's current dataset. */
  private async resync() {
    try {
      this.offlineStart = false;
      if (this.live === 'offline') this.setStatus('connecting');
      const server = await this.fetchState();
      if (!server) {
        // Server was empty while we were offline: our data becomes the shared data.
        const local = {} as Record<string, unknown>;
        for (const c of ALL) local[c] = KEYED[c] ? [...(this.synced.get(c)?.values() ?? [])] : this.synced.get(c)?.get('_');
        await this.http('/api/init', { method: 'POST', body: JSON.stringify({ data: local }) }, 20000);
        return;
      }
      if (this.queue.length) {
        this.setStatus('live');
        await this.send();
        if (this.queue.length) return; // still unreachable; try again later
      }
      const fresh = await this.fetchState();
      if (fresh) {
        this.setSynced(fresh);
        this.handlers?.onReplace(fresh);
        void this.cache.save(fresh, new Set(ALL)).catch(() => undefined);
      }
      this.setStatus('live');
    } catch {
      this.setStatus('offline');
      this.scheduleReconnect();
    }
  }
}
