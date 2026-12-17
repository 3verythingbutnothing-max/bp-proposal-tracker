import { todayISO } from '../domain/dates';
import { same } from '../domain/merge';
import { adoptOldGoal, normalizeAgreement, normalizeData, normalizeProposal, normalizeSettings } from '../domain/normalize';
import { mergeScored } from '../domain/scoring';
import type { Agreement, AppData, Category, ComplexityConfig, Proposal, Settings } from '../domain/types';
import type { Collection, DataRepository, LiveHandlers, LiveStatus, LocalRepository, RemoteOp, UnsentOp } from './repository';

/**
 * Shared, live data for the whole team.
 *
 *   • Load: GET /api/state (the whole dataset). If the server is empty, the first browser seeds it.
 *   • Save: the store's changed collections are compared record by record with what this browser
 *     last had, and only the changed records are POSTed to /api/ops.
 *   • Live: a WebSocket delivers every save, our own included, numbered in the order the server
 *     stored them. A save only takes effect when it comes back this way.
 *   • Offline: changes wait in `outbox`, which is also kept in IndexedDB so closing the browser
 *     doesn't lose them. On reconnect they are combined with the server's data and sent.
 *
 * The server only keeps the last version of each record, so a save can overwrite one its author
 * hadn't seen yet. Each save therefore says which revision it was based on (`b`). From that every
 * browser works out what the save changed and applies just that (see domain/merge). All of them do
 * so in the same order, so they all get the same record, with later saves winning where two changed
 * the same field. If the result differs from what the server kept, the author sends it.
 */

const KEYED: Partial<Record<Collection, string>> = {
  employees: 'id',
  categories: 'id',
  tags: 'id',
  proposals: 'id',
  tasks: 'id',
  agreements: 'id',
  sources: 'id',
  scoringVersions: 'version',
};
const ALL: Collection[] = ['employees', 'categories', 'tags', 'proposals', 'tasks', 'agreements', 'sources', 'scoringVersions', 'settings', 'meta'];
const BATCH = 400;
/** The server asks everyone to download again instead of passing on a larger save, so bigger ones are split. */
const BATCH_CHARS = 400 * 1024;

const LOCK = 'bp-tracker-tab:';

/** Normalize incoming records before they are recorded as synced (see domain/normalize). */
function normalizeOp(op: RemoteOp): RemoteOp {
  if (op.v == null) return op;
  if (op.c === 'settings') return { ...op, v: normalizeSettings(op.v as Settings) };
  if (op.c === 'proposals') return { ...op, v: normalizeProposal(op.v as Proposal) };
  if (op.c === 'agreements') return { ...op, v: normalizeAgreement(op.v as Agreement) };
  return op;
}

const keyOf = (op: { c: Collection; id: string }) => `${op.c}:${op.id}`;

/** Every record of a dataset by `collection:id`. */
function flatten(data: AppData): Map<string, RemoteOp> {
  const out = new Map<string, RemoteOp>();
  for (const c of ALL) {
    const idField = KEYED[c];
    const list = idField ? ((data[c] as unknown as Record<string, unknown>[]) ?? []).map((v) => ({ c, id: String(v[idField]), v })) : data[c] != null ? [{ c, id: '_', v: data[c] }] : [];
    for (const op of list) out.set(keyOf(op), op);
  }
  return out;
}

function unflatten(records: Iterable<RemoteOp>): AppData {
  const data: Record<string, unknown> = {};
  for (const c of ALL) if (KEYED[c]) data[c] = [];
  for (const { c, v } of records) {
    if (v == null) continue;
    if (KEYED[c]) (data[c] as unknown[]).push(v);
    else data[c] = v;
  }
  return data as unknown as AppData;
}

type Sent = RemoteOp & { b: number };

/** Where a record's earlier versions are kept, so a save based on one of them can be understood. */
const HISTORY = 40;
/** How long an overwritten change may stay missing on the server before someone other than its author puts it back. */
const REPAIR_MS = 3000;
const ECHO_MS = 6000;

export class SyncRepository implements DataRepository {
  readonly kind = 'remote' as const;
  readonly label = 'Shared team workspace (live)';
  /** This tab, so it can tell its own changes from other people's. */
  private clientId = (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)).slice(0, 12);
  /** Every record as this browser shows it, unsent changes included. */
  private seen = new Map<string, RemoteOp>();
  /** Every record with all saves up to `rev` applied. The same in every browser. */
  private agreed = new Map<string, unknown>();
  /** Every record as the server has it stored. */
  private stored = new Map<string, unknown>();
  /** Newest server revision applied here, and the one the first full download had. */
  private rev = 0;
  private stateRev = 0;
  /** Earlier agreed versions of records, the revisions they were current in, and when the current one began. */
  private past = new Map<string, { from: number; to: number; v: unknown }[]>();
  private since = new Map<string, number>();
  /** Records whose history we don't have in full, until a save settles them. */
  private unsure = new Set<string>();
  private repairs = new Map<string, ReturnType<typeof setTimeout>>();
  /** Records with something to send. */
  private outbox = new Set<string>();
  /** Records sent and not yet back on the live connection. `ok`: the server has confirmed it. */
  private inflight = new Map<string, { op: Sent; ok: boolean }>();
  /** Saves that got no answer, which the server may have stored anyway. */
  private unanswered = new Map<string, unknown>();
  private hasUnsent = false;

  private handlers: LiveHandlers | null = null;
  private live: LiveStatus = 'connecting';
  private ws: WebSocket | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private serverEmpty = false;
  /** Started without a connection: a local seed must never overwrite a populated server. */
  private offlineStart = false;
  private sending: Promise<void> | null = null;
  /** While the whole dataset is being exchanged, nothing is sent and live changes wait here. */
  private held: { ops: Partial<Sent>[]; rev?: number; from?: string }[] | null = null;
  private resyncAgain = false;

  constructor(
    private base: string,
    private cache: LocalRepository,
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

  /* ───────────── records ───────────── */

  private mine(key: string): unknown {
    return this.seen.get(key)?.v ?? null;
  }

  private show(key: string, v: unknown): RemoteOp {
    const i = key.indexOf(':');
    const op: RemoteOp = { c: key.slice(0, i) as Collection, id: key.slice(i + 1), v: v ?? null };
    if (v == null) this.seen.delete(key);
    else this.seen.set(key, op);
    return op;
  }

  /** Start over from a dataset that is exactly what the server has at `rev`. */
  private adopt(data: AppData, rev: number) {
    this.seen = flatten(data);
    this.settle(new Map([...this.seen].map(([k, op]) => [k, op.v])), rev);
    this.outbox.clear();
  }

  private settle(records: Map<string, unknown>, rev: number) {
    if (!this.rev || rev < this.rev) {
      this.stateRev = rev;
      this.past.clear();
      this.since.clear();
    } else {
      // Keep the versions from before this download: a save based on one may still be on its way.
      for (const key of new Set([...this.agreed.keys(), ...records.keys()])) {
        const before = this.agreed.get(key) ?? null;
        if (same(before, records.get(key) ?? null)) continue;
        this.remember(key, before, this.rev);
        this.since.set(key, rev);
      }
    }
    this.stored = records;
    this.agreed = new Map(records);
    this.rev = rev;
    this.unsure.clear();
    this.inflight.clear();
    this.unanswered.clear();
    for (const t of this.repairs.values()) clearTimeout(t);
    this.repairs.clear();
  }

  private remember(key: string, v: unknown, to: number) {
    const from = this.since.get(key) ?? this.stateRev;
    this.past.set(key, [...(this.past.get(key) ?? []), { from, to, v }].slice(-HISTORY));
  }

  /** Combine two versions of a record (see mergeScored for what proposals need on top). */
  private merge(key: string, base: unknown, ours: unknown, theirs: unknown): unknown {
    const of = (prefix: string) => [...this.agreed].filter(([k, v]) => v && k.startsWith(prefix)).map(([, v]) => v);
    return mergeScored(base, ours, theirs, key.startsWith('proposals:') && (() => ({ versions: of('scoringVersions:') as ComplexityConfig[], categories: of('categories:') as Category[] })));
  }

  /** Note what changed in these collections since the store last saved. */
  private stage(data: AppData, changed: ReadonlySet<Collection>) {
    const now = flatten(data);
    for (const [key, op] of now) {
      if (!changed.has(op.c) || this.seen.get(key)?.v === op.v) continue;
      this.seen.set(key, op);
      this.outbox.add(key);
    }
    for (const [key, op] of [...this.seen]) {
      if (!changed.has(op.c) || now.has(key)) continue;
      this.seen.delete(key);
      this.outbox.add(key);
    }
  }

  /** Hand combined or incoming records to the store. */
  private deliver(ops: RemoteOp[]) {
    if (!ops.length) return;
    this.handlers?.onOps(ops);
    void this.cache.save(unflatten(this.seen.values()), new Set(ops.map((o) => o.c))).catch(() => undefined);
  }

  /** What our version of a record was built on, as far as the server's copy goes. */
  private basis(key: string): unknown {
    const sent = this.inflight.get(key);
    return (sent?.ok ? sent.op.v : this.stored.get(key)) ?? null;
  }

  private keepUnsent(taken?: string[]) {
    const ops = [...new Set([...this.inflight.keys(), ...this.outbox])].map((key): UnsentOp => {
      const i = key.indexOf(':');
      return { c: key.slice(0, i) as Collection, id: key.slice(i + 1), v: this.mine(key), base: this.basis(key) };
    });
    if (!ops.length && !this.hasUnsent && !taken?.length) return;
    this.hasUnsent = ops.length > 0;
    void this.cache.saveUnsent(this.clientId, ops, taken).catch(() => undefined);
  }

  /** The agreed version of a record at an earlier revision, or undefined if it isn't known here. */
  private versionAt(key: string, rev: number): unknown {
    return this.past.get(key)?.findLast((p) => p.from <= rev && rev <= p.to)?.v;
  }

  /** The next save in the server's order, from anyone. */
  private receive(incoming: Partial<Sent>[], rev = this.rev + 1, from?: string) {
    if (this.held) {
      this.held.push({ ops: incoming, rev, from });
      return;
    }
    if (rev <= this.rev) return;
    if (rev > this.rev + 1) {
      // Something in between never arrived.
      void this.resync();
      return;
    }
    this.handlers?.beforeRemote();
    const own = from === this.clientId;
    const out: RemoteOp[] = [];
    for (const raw of incoming) {
      const op = normalizeOp(raw as RemoteOp);
      const key = keyOf(op);
      const v = op.v ?? null;
      const before = this.agreed.get(key) ?? null;
      const began = this.since.get(key) ?? this.stateRev;
      let next: unknown = v;
      if (raw.b == null) {
        // From a browser still on an older version of the site.
        if (op.c === 'settings' && v) next = adoptOldGoal(before as Settings, v as Settings, Number(todayISO().slice(0, 4)));
      } else if (raw.b < began) {
        // Its author hadn't seen the version it replaced: apply only what the author changed.
        const base = this.versionAt(key, raw.b);
        if (base === undefined) this.unsure.add(key);
        else next = this.merge(key, base, v, before);
      } else this.unsure.delete(key);

      // Our own save coming back: what we did since then, an undo for example, started from that save.
      const sent = own ? this.inflight.get(key) : undefined;
      this.remember(key, before, rev - 1);
      this.since.set(key, rev);
      this.agreed.set(key, next);
      this.stored.set(key, v);
      if (own) this.inflight.delete(key);
      if (!same(next, v)) {
        if (own) this.outbox.add(key);
        else this.repairLater(key);
      }
      const mine = this.mine(key);
      const merged = this.merge(key, sent ? sent.op.v : before, mine, next);
      if (!same(merged, next)) this.outbox.add(key);
      if (!same(merged, mine)) out.push(this.show(key, merged));
    }
    this.rev = rev;
    this.deliver(out);
    this.keepUnsent();
    void this.send();
  }

  /** Normally the author of an overlapping save sends the combined record. If that doesn't happen, do it here. */
  private repairLater(key: string) {
    if (this.repairs.has(key)) return;
    const run = () => {
      this.repairs.delete(key);
      const [agreed, stored] = [this.agreed.get(key) ?? null, this.stored.get(key) ?? null];
      if (same(agreed, stored)) return;
      if (this.unsure.delete(key)) {
        // We can't be certain of our version, so take the server's.
        const merged = this.merge(key, agreed, this.mine(key), stored);
        this.agreed.set(key, stored);
        if (!same(merged, this.mine(key))) this.deliver([this.show(key, merged)]);
        return;
      }
      this.outbox.add(key);
      void this.send();
    };
    this.repairs.set(key, setTimeout(run, REPAIR_MS * (1 + Math.random())));
  }

  /** Combine a full download with anything the server doesn't have yet. Unchanged records keep their identity. */
  private reconcile(fresh: AppData, rev: number): AppData {
    const next = flatten(fresh);
    const records = new Map([...next].map(([k, op]) => [k, op.v]));
    const unsent: string[] = [];
    for (const key of new Set([...this.seen.keys(), ...this.outbox, ...this.inflight.keys(), ...next.keys()])) {
      const mine = this.mine(key);
      const theirs = records.get(key) ?? null;
      const base = this.unanswered.has(key) && same(this.unanswered.get(key), theirs) ? theirs : this.basis(key);
      const v = same(mine, base) ? theirs : this.merge(key, base, mine, theirs);
      if (!same(v, theirs)) unsent.push(key);
      if (!same(v, mine)) this.show(key, v);
    }
    this.settle(records, rev);
    this.outbox = new Set(unsent);
    const data = unflatten(this.seen.values());
    void this.cache.save(data, new Set(ALL)).catch(() => undefined);
    this.keepUnsent();
    return data;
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

  private async fetchState(): Promise<{ data: AppData | null; rev: number }> {
    const { status, body } = await this.http<{ data: AppData | null; rev?: number }>('/api/state', undefined, 10000);
    if (status !== 200 || !body) throw new Error(`state ${status}`);
    return { data: body.data ? normalizeData(body.data) : null, rev: body.rev ?? 0 };
  }

  /** Offer this browser's data to an empty server. False if someone else got there first. */
  private async seed(data: AppData): Promise<boolean> {
    const { status, body } = await this.http<{ rev?: number }>('/api/init', { method: 'POST', body: JSON.stringify({ data }) }, 20000);
    if (status === 409) return false;
    if (status !== 200) throw new Error(`init ${status}`);
    this.settle(new Map([...flatten(data)].map(([k, op]) => [k, op.v])), body?.rev ?? 0);
    this.outbox = new Set([...this.outbox].filter((key) => !same(this.mine(key), this.stored.get(key) ?? null)));
    this.keepUnsent();
    return true;
  }

  /* ───────────── DataRepository ───────────── */

  /** Pick up changes a closed tab never got to send. */
  private async loadUnsent() {
    const locks = globalThis.navigator?.locks;
    const open = new Set(((await locks?.query().catch(() => null))?.held ?? []).map((l) => l.name));
    void locks?.request(LOCK + this.clientId, () => new Promise(() => undefined)).catch(() => undefined);
    const { tabs, ops } = await this.cache.loadUnsent((tab) => tab === this.clientId || open.has(LOCK + tab));
    for (const { base, ...op } of ops) {
      const key = keyOf(op);
      if (this.outbox.has(key)) this.show(key, this.merge(key, base, op.v ?? null, this.mine(key)));
      else {
        this.stored.set(key, base);
        this.show(key, op.v);
        this.outbox.add(key);
      }
    }
    return tabs;
  }

  async load(): Promise<AppData | null> {
    const taken = await this.loadUnsent().catch(() => []);
    try {
      const { data, rev } = await this.fetchState();
      this.connect();
      if (data) {
        const merged = this.reconcile(data, rev);
        this.keepUnsent(taken);
        return merged;
      }
      this.serverEmpty = true;
      return null;
    } catch {
      // Server unreachable: work from this browser's cache and keep trying to reconnect.
      this.offlineStart = true;
      this.setStatus('offline');
      this.scheduleReconnect();
      const stored = await this.cache.load().catch(() => null);
      if (!stored) return null;
      const unsent = [...this.outbox].map((key) => ({ key, base: this.stored.get(key), v: this.mine(key) }));
      this.adopt(normalizeData(stored), 0);
      for (const { key, base, v } of unsent) {
        this.stored.set(key, base ?? null);
        this.show(key, v);
        this.outbox.add(key);
      }
      this.keepUnsent(taken);
      return unflatten(this.seen.values());
    }
  }

  async save(data: AppData, changed: ReadonlySet<Collection>): Promise<void> {
    void this.cache.save(data, changed).catch(() => undefined);
    if (this.serverEmpty && changed.size === ALL.length) {
      // First visitor ever: seed the shared workspace (refused if someone else got there first).
      this.serverEmpty = false;
      this.adopt(data, 0);
      this.held = [];
      const seeded = await this.seed(data).catch(() => null);
      if (seeded == null) this.goOffline();
      this.release();
      if (seeded === false) await this.resync();
      return;
    }
    if (this.offlineStart && !this.seen.size) {
      // A local seed made while offline is never pushed over the shared data.
      this.adopt(data, 0);
      return;
    }
    this.stage(data, changed);
    this.keepUnsent();
    // Let the caller finish first: combining with someone else's change may come right after this.
    await Promise.resolve();
    await this.send();
  }

  private send(): Promise<void> {
    if (this.sending) return this.sending;
    // Only while connected: after a gap, what others did meanwhile has to be downloaded first.
    if (!this.outbox.size || this.held || this.live !== 'live') return Promise.resolve();
    this.sending = this.drain().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  private async drain() {
    let size = BATCH;
    while (!this.held) {
      const batch: { key: string; op: Sent }[] = [];
      const parts: string[] = [];
      let chars = 0;
      for (const key of [...this.outbox]) {
        if (batch.length === size) break;
        // One save of a record at a time: the next waits until this one is back.
        if (this.inflight.has(key)) continue;
        this.outbox.delete(key);
        const v = this.mine(key);
        const stored = this.stored.get(key) ?? null;
        if (same(v, stored) && same(this.agreed.get(key) ?? null, stored)) continue;
        const i = key.indexOf(':');
        const op: Sent = { c: key.slice(0, i) as Collection, id: key.slice(i + 1), v, b: this.rev };
        const text = JSON.stringify(op);
        if (batch.length && chars + text.length > BATCH_CHARS) {
          this.outbox.add(key);
          break;
        }
        chars += text.length;
        parts.push(text);
        batch.push({ key, op });
        this.inflight.set(key, { op, ok: false });
      }
      if (!batch.length) {
        this.keepUnsent();
        return;
      }
      const { status } = await this.http('/api/ops', { method: 'POST', body: `{"clientId":${JSON.stringify(this.clientId)},"ops":[${parts.join(',')}]}` }, 15000).catch(() => ({ status: 0 }));
      const waiting = batch.filter(({ key, op }) => this.inflight.get(key)?.op === op);
      if (status === 200) {
        for (const { key } of waiting) this.inflight.get(key)!.ok = true;
        this.keepUnsent();
        if (waiting.length) this.expect(waiting);
        continue;
      }
      for (const { key, op } of waiting) {
        this.inflight.delete(key);
        if (!status) this.unanswered.set(key, op.v);
      }
      const refused = status === 400 || status === 413;
      if (refused && batch.length === 1) {
        // The server will never take this record (for example it is too large). Go back to the shared version.
        const { key } = batch[0];
        this.outbox.delete(key);
        this.deliver([this.show(key, this.agreed.get(key) ?? null)]);
        this.keepUnsent();
        continue;
      }
      for (const { key } of waiting) this.outbox.add(key);
      if (refused) {
        size = Math.ceil(batch.length / 2);
        continue;
      }
      this.goOffline();
      return;
    }
  }

  /** Saved, but the live connection should also bring it back. If it doesn't, download everything again. */
  private expect(batch: { key: string; op: Sent }[]) {
    setTimeout(() => {
      if (this.ws?.readyState === 1 && batch.some(({ key, op }) => this.inflight.get(key)?.op === op)) void this.resync(true);
    }, ECHO_MS);
  }

  async replace(data: AppData): Promise<void> {
    for (let i = 0; this.held && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
    if (this.held) throw new Error('Still connecting');
    this.held = [];
    try {
      await this.sending;
      const { status, body } = await this.http<{ rev?: number }>('/api/replace', { method: 'POST', body: JSON.stringify({ clientId: this.clientId, data }) }, 30000);
      if (status !== 200) throw new Error(`replace ${status}`);
      this.handlers?.beforeRemote();
      this.adopt(data, body?.rev ?? this.rev);
      this.keepUnsent();
      this.handlers?.onReplace(data);
      void this.cache.save(data, new Set(ALL)).catch(() => undefined);
    } finally {
      this.release();
    }
  }

  async clear(): Promise<void> {
    await this.cache.clear();
  }

  /* ───────────── WebSocket ───────────── */

  private connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    if (this.live !== 'live') this.setStatus('connecting');
    const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/api/ws?client=${this.clientId}`);
    this.ws = ws;
    let ping: ReturnType<typeof setInterval> | null = null;
    ws.onopen = () => {
      ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 30000);
      this.setStatus('live');
      // Also on the first connection: something may have changed since the data was loaded.
      void this.resync();
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let msg: { t: string; ops?: RemoteOp[]; from?: string; n?: number; rev?: number };
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.t === 'ops' && msg.ops) this.receive(msg.ops, msg.rev, msg.from);
      else if (msg.t === 'reload' && (msg.rev == null || msg.rev > this.rev)) void this.resync();
      else if (msg.t === 'presence' && typeof msg.n === 'number') this.handlers?.onPresence?.(msg.n);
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

  private goOffline() {
    this.setStatus('offline');
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.retryTimer) return;
    const delay = Math.min(30000, 1000 * 2 ** this.retry);
    this.retry++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // A failed request can leave the live connection open, so there may be nothing to reconnect.
      if (this.ws?.readyState === 1) void this.resync();
      else this.connect();
    }, delay);
  }

  /** Let live changes that waited through, then send what is queued. */
  private release() {
    const waiting = this.held ?? [];
    this.held = null;
    for (const { ops, rev, from } of waiting) this.receive(ops, rev, from);
    if (this.resyncAgain) void this.resync();
    else void this.send();
  }

  /** Take the server's current dataset, combined with changes not sent yet, and send those. */
  private async resync(force = false) {
    if (this.held) {
      this.resyncAgain = true;
      return;
    }
    this.held = [];
    try {
      do {
        this.resyncAgain = false;
        await this.sending;
        const { data, rev } = await this.fetchState();
        this.handlers?.beforeRemote();
        if (!data) {
          // Server was empty while we were offline: our data becomes the shared data.
          if (!(await this.seed(unflatten(this.seen.values())))) this.resyncAgain = true;
        } else if (force || rev !== this.rev || !rev) {
          this.handlers?.onReplace(this.reconcile(data, rev));
        }
      } while (this.resyncAgain);
      this.offlineStart = false;
      this.retry = 0;
      this.setStatus('live');
    } catch {
      this.goOffline();
    } finally {
      this.release();
    }
  }
}

