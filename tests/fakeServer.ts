import { vi } from 'vitest';
import type { RemoteOp } from '../src/data/repository';
import type { AppData } from '../src/domain/types';

/** The sync server's rules in memory: last version of each record wins, every write gets the next revision. */
export class FakeServer {
  rev = 1;
  records = new Map<string, RemoteOp>();
  sockets = new Set<FakeSocket>();
  down = false;
  /** Set to make requests of one kind wait until `open()` is called. */
  gates = new Map<string, Promise<void>>();
  refuse: (op: RemoteOp) => boolean = () => false;
  posts = 0;
  received: RemoteOp[] = [];

  constructor(data: AppData) {
    this.load(data);
  }
  load(data: AppData) {
    this.records.clear();
    for (const [c, v] of Object.entries(data)) {
      if (Array.isArray(v)) for (const x of v) this.records.set(`${c}:${x.id ?? x.version}`, { c: c as RemoteOp['c'], id: String(x.id ?? x.version), v: x });
      else this.records.set(`${c}:_`, { c: c as RemoteOp['c'], id: '_', v });
    }
  }
  data() {
    const out: Record<string, unknown> = { employees: [], categories: [], tags: [], proposals: [], tasks: [], agreements: [], sources: [], scoringVersions: [] };
    for (const { c, v } of this.records.values()) Array.isArray(out[c]) ? (out[c] as unknown[]).push(v) : (out[c] = v);
    return structuredClone(out) as unknown as AppData;
  }
  store(ops: RemoteOp[], from: string) {
    this.rev++;
    // Like the real server, keep only the record itself.
    for (const { c, id, v } of ops) v == null ? this.records.delete(`${c}:${id}`) : this.records.set(`${c}:${id}`, { c, id, v });
    this.tell({ t: 'ops', rev: this.rev, from, ops });
    return this.rev;
  }
  tell(msg: { t: string; rev: number; from: string; ops?: RemoteOp[] }) {
    // Like the real server, a large save only tells everyone to download again.
    if (msg.ops && JSON.stringify(msg).length > 512 * 1024) msg = { t: 'reload', rev: msg.rev, from: msg.from };
    for (const s of this.sockets) s.deliver(JSON.stringify(msg));
  }
  gate(path: string) {
    let open!: () => void;
    this.gates.set(path, new Promise<void>((r) => (open = r)));
    return () => {
      this.gates.delete(path);
      open();
    };
  }
  async handle(url: string, init?: RequestInit) {
    const path = new URL(url).pathname;
    const reply = (status: number, body: unknown) => ({ status, json: async () => body });
    if (this.down) throw new TypeError('network');
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (path === '/api/state') {
      const res = reply(200, { rev: this.rev, data: this.data() });
      await this.gates.get(path);
      return res;
    }
    if (path === '/api/ops') {
      this.posts++;
      await this.gates.get(path);
      if (this.down) throw new TypeError('network');
      const ops = body.ops as RemoteOp[];
      if (!ops.length || ops.length > 1000 || ops.some(this.refuse)) return reply(400, { error: 'bad' });
      this.received.push(...ops);
      const rev = this.store(ops, body.clientId);
      await this.gates.get('reply');
      return reply(200, { rev });
    }
    if (path === '/api/replace') {
      this.rev++;
      this.load(body.data);
      this.tell({ t: 'reload', rev: this.rev, from: body.clientId });
      return reply(200, { rev: this.rev });
    }
    return reply(404, null);
  }
  cut() {
    this.down = true;
    for (const s of [...this.sockets]) s.close();
  }
}

let server: FakeServer;

/** Make `fetch` and `WebSocket` talk to this server. Undo with vi.unstubAllGlobals(). */
export function serve(s: FakeServer) {
  server = s;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => server.handle(url, init));
  return s;
}

export class FakeSocket {
  readyState = 0;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  constructor() {
    queueMicrotask(() => {
      if (server.down) return this.close();
      this.readyState = 1;
      server.sockets.add(this);
      this.onopen?.();
    });
  }
  /** Milliseconds live messages take to get here, e.g. longer than the reply to a save. */
  lag = 0;
  deliver(data: string) {
    const go = () => this.readyState === 1 && this.onmessage?.({ data });
    if (this.lag) setTimeout(go, this.lag);
    else queueMicrotask(go);
  }
  send() {}
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    server.sockets.delete(this);
    this.onclose?.();
  }
}
