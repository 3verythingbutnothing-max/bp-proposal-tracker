import { DurableObject } from 'cloudflare:workers';

/**
 * Live sync server for the B&P Proposal Tracker demo.
 *
 * One Durable Object ("team") holds the whole shared dataset, one storage key per record, and
 * relays every change to all connected browsers over WebSockets (hibernation API, so idle
 * connections cost nothing).
 *
 *   GET  /api/state    → { rev, data | null }
 *   POST /api/init     → seed an empty workspace (409 + current data if already seeded)
 *   POST /api/ops      → apply record changes, broadcast them
 *   POST /api/replace  → replace everything (reset demo, restore backup), broadcast reload
 *   GET  /api/ws       → WebSocket for live changes and presence
 *
 * There is no login (by design for this demo). Writes are limited to browsers on the allowed
 * origins, payloads are size-checked and only known collections are accepted.
 */

interface Env {
  WORKSPACE: DurableObjectNamespace<Workspace>;
  ALLOWED_ORIGINS: string;
}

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
const SINGLE = ['settings', 'meta'];
const COLLECTIONS = [...Object.keys(KEYED), ...SINGLE];
const MAX_BODY = 12 * 1024 * 1024;
const MAX_RECORD = 512 * 1024;
const MAX_OPS = 1000;
/** Larger broadcasts tell clients to reload instead (WebSocket message limits). */
const MAX_BROADCAST = 512 * 1024;

type Op = { c: string; id: string; v: unknown };
type Data = Record<string, unknown>;

function allowedOrigin(req: Request, env: Env): string | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  return env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).includes(origin) ? origin : null;
}

function cors(origin: string | null): HeadersInit {
  return origin
    ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' }
    : { vary: 'origin' };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = allowedOrigin(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: origin ? 204 : 403, headers: cors(origin) });
    if (url.pathname === '/' || url.pathname === '/health') return new Response('B&P Proposal Tracker sync: ok', { headers: { 'content-type': 'text/plain' } });
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    // Browsers always send Origin on these requests; anything else is refused.
    if (!origin) return new Response('Origin not allowed', { status: 403 });
    const stub = env.WORKSPACE.get(env.WORKSPACE.idFromName('team'));
    const res = await stub.fetch(req);
    if (res.webSocket) return res;
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors(origin))) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  },
};

export class Workspace extends DurableObject<Env> {
  private cache: Map<string, unknown> | null = null;
  private rev = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private async load(): Promise<Map<string, unknown>> {
    if (this.cache) return this.cache;
    const m = new Map<string, unknown>();
    const rows = await this.ctx.storage.list({ prefix: 'r:' });
    for (const [k, v] of rows) m.set(k.slice(2), v);
    this.rev = ((await this.ctx.storage.get<number>('rev')) ?? 0) as number;
    this.cache = m;
    return m;
  }

  private toData(m: Map<string, unknown>): Data | null {
    if (!m.size) return null;
    const data: Data = {};
    for (const c of Object.keys(KEYED)) data[c] = [];
    for (const [k, v] of m) {
      const i = k.indexOf(':');
      const c = k.slice(0, i);
      if (KEYED[c]) (data[c] as unknown[]).push(v);
      else if (SINGLE.includes(c)) data[c] = v;
    }
    return data;
  }

  private static opsFromData(data: Data): Op[] {
    const ops: Op[] = [];
    for (const c of COLLECTIONS) {
      const v = data[c];
      if (KEYED[c]) {
        if (!Array.isArray(v)) continue;
        for (const x of v) ops.push({ c, id: String((x as Record<string, unknown>)[KEYED[c]]), v: x });
      } else if (v != null) ops.push({ c, id: '_', v });
    }
    return ops;
  }

  private static valid(op: Op): boolean {
    if (!op || typeof op.c !== 'string' || !COLLECTIONS.includes(op.c)) return false;
    if (typeof op.id !== 'string' || !op.id || op.id.length > 120) return false;
    if (SINGLE.includes(op.c) && op.id !== '_') return false;
    if (op.v != null && (typeof op.v !== 'object' || JSON.stringify(op.v).length > MAX_RECORD)) return false;
    return true;
  }

  private async write(ops: Op[]) {
    const m = await this.load();
    const puts: Record<string, unknown> = {};
    const dels: string[] = [];
    for (const op of ops) {
      const key = `${op.c}:${op.id}`;
      if (op.v == null) {
        m.delete(key);
        dels.push(`r:${key}`);
      } else {
        m.set(key, op.v);
        puts[`r:${key}`] = op.v;
      }
    }
    const entries = Object.entries(puts);
    for (let i = 0; i < entries.length; i += 128) await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 128)));
    for (let i = 0; i < dels.length; i += 128) await this.ctx.storage.delete(dels.slice(i, i + 128));
    this.rev++;
    await this.ctx.storage.put('rev', this.rev);
  }

  private broadcast(msg: object) {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        /* closed */
      }
    }
  }

  private presence() {
    this.broadcast({ t: 'presence', n: this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN).length });
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    if (url.pathname === '/api/ws') {
      if (req.headers.get('upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const pair = new WebSocketPair();
      const client = url.searchParams.get('client')?.slice(0, 40) ?? '';
      this.ctx.acceptWebSocket(pair[1], [client]);
      // Presence after the new socket is registered.
      queueMicrotask(() => this.presence());
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (url.pathname === '/api/state' && req.method === 'GET') {
      const m = await this.load();
      return json({ rev: this.rev, data: this.toData(m) });
    }

    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const len = Number(req.headers.get('content-length') ?? 0);
    if (len > MAX_BODY) return json({ error: 'Too large' }, 413);
    let body: { clientId?: string; ops?: Op[]; data?: Data };
    try {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: 'Too large' }, 413);
      body = JSON.parse(text);
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    const from = String(body.clientId ?? '').slice(0, 40);

    if (url.pathname === '/api/init') {
      const m = await this.load();
      if (m.size) return json({ rev: this.rev, data: this.toData(m) }, 409);
      const ops = body.data ? Workspace.opsFromData(body.data) : [];
      if (!ops.length || !ops.every(Workspace.valid)) return json({ error: 'Invalid data' }, 400);
      await this.write(ops);
      this.broadcast({ t: 'reload', rev: this.rev, from });
      return json({ rev: this.rev });
    }

    if (url.pathname === '/api/replace') {
      const ops = body.data ? Workspace.opsFromData(body.data) : [];
      if (!ops.length || !ops.every(Workspace.valid)) return json({ error: 'Invalid data' }, 400);
      const m = await this.load();
      const keep = new Set(ops.map((o) => `${o.c}:${o.id}`));
      const removals: Op[] = [...m.keys()].filter((k) => !keep.has(k)).map((k) => ({ c: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1), v: null }));
      await this.write([...removals, ...ops]);
      this.broadcast({ t: 'reload', rev: this.rev, from });
      return json({ rev: this.rev });
    }

    if (url.pathname === '/api/ops') {
      const ops = body.ops;
      if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS || !ops.every(Workspace.valid)) return json({ error: 'Invalid ops' }, 400);
      await this.write(ops);
      const msg = { t: 'ops', rev: this.rev, from, ops };
      if (JSON.stringify(msg).length > MAX_BROADCAST) this.broadcast({ t: 'reload', rev: this.rev, from });
      else this.broadcast(msg);
      return json({ rev: this.rev });
    }

    return json({ error: 'Not found' }, 404);
  }

  async webSocketClose(ws: WebSocket) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    this.presence();
  }

  async webSocketError() {
    this.presence();
  }
}
