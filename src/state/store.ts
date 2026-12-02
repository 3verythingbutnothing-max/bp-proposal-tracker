import { useSyncExternalStore } from 'react';
import { buildRows, type AnalyticsContext, type Row } from '../domain/analytics';
import { fmtDate, todayISO } from '../domain/dates';
import { DEFAULT_SETTINGS, REFRESH_TAG_ID, defaultScoringConfig } from '../domain/defaults';
import { computeComplexity, emptyComplexity, snapshotFrom, validateScoringConfig } from '../domain/scoring';
import type {
  Activity,
  ActivityType,
  AppData,
  Category,
  ComplexityConfig,
  DeliveryException,
  Employee,
  FirstPass,
  ISODate,
  Note,
  Proposal,
  Settings,
  Tag,
} from '../domain/types';
import { generateSeed, SCHEMA_VERSION } from '../data/seed';
import type { Collection, DataRepository } from '../data/repository';

/**
 * Single source of truth. Every page reads from and writes to this store; there are no
 * per-page copies of proposal data. Writes are persisted through the DataRepository.
 */

export const uid = (prefix = 'id') =>
  `${prefix}-${(globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 13)}`;

const now = () => new Date().toISOString();

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

interface StoreState {
  data: AppData;
  ready: boolean;
  saveState: SaveState;
  storageLabel: string;
  canUndo: boolean;
}

type Listener = () => void;

function emptyData(): AppData {
  return {
    employees: [], categories: [], tags: [], proposals: [],
    scoringVersions: [defaultScoringConfig(now())],
    settings: { ...DEFAULT_SETTINGS },
    meta: { schemaVersion: SCHEMA_VERSION, seededAt: now(), seedAnchor: todayISO(), seed: 0 },
  };
}

class Store {
  private state: StoreState = { data: emptyData(), ready: false, saveState: 'idle', storageLabel: '', canUndo: false };
  private listeners = new Set<Listener>();
  private repo: DataRepository | null = null;
  private pending = new Set<Collection>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Each undo entry records only the proposals that action changed (id → previous version, or
   * null when the action created it), so undo never discards unrelated later edits.
   */
  private undoStack: { label: string; before: Map<string, Proposal | null> }[] = [];
  private rowsCache: { key: unknown[]; rows: Row[] } | null = null;

  getState = () => this.state;
  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  private emit() {
    for (const l of this.listeners) l();
  }

  get data() {
    return this.state.data;
  }

  get activeConfig(): ComplexityConfig {
    const v = this.state.data.scoringVersions;
    return v.reduce((a, b) => (b.version > a.version ? b : a), v[0]);
  }

  async init(repo: DataRepository) {
    this.repo = repo;
    let data: AppData | null = null;
    try {
      data = await repo.load();
    } catch {
      data = null;
    }
    if (!data || data.meta?.schemaVersion !== SCHEMA_VERSION || !data.proposals) {
      data = generateSeed(todayISO());
      await repo.save(data, new Set(['employees', 'categories', 'tags', 'proposals', 'scoringVersions', 'settings', 'meta']));
    }
    this.state = { ...this.state, data, ready: true, storageLabel: repo.label };
    this.emit();
  }

  /* ───────────── internal commit / persistence ───────────── */

  private commit(patch: Partial<AppData>, opts: { undo?: string } = {}) {
    if (opts.undo && patch.proposals) {
      const prevById = new Map(this.state.data.proposals.map((p) => [p.id, p]));
      const before = new Map<string, Proposal | null>();
      const nextIds = new Set<string>();
      for (const p of patch.proposals) {
        nextIds.add(p.id);
        const old = prevById.get(p.id);
        if (old !== p) before.set(p.id, old ?? null);
      }
      for (const [id, old] of prevById) if (!nextIds.has(id)) before.set(id, old);
      if (before.size) {
        this.undoStack.push({ label: opts.undo, before });
        if (this.undoStack.length > 40) this.undoStack.shift();
      }
    }
    const data = { ...this.state.data, ...patch };
    for (const k of Object.keys(patch) as Collection[]) this.pending.add(k);
    this.state = { ...this.state, data, saveState: 'saving', canUndo: this.undoStack.length > 0 };
    this.emit();
    this.schedule();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 250);
  }

  async flush() {
    if (!this.repo || !this.pending.size) return;
    const changed = new Set(this.pending);
    this.pending.clear();
    try {
      await this.repo.save(this.state.data, changed);
      this.state = { ...this.state, saveState: 'saved' };
    } catch {
      this.state = { ...this.state, saveState: 'error' };
    }
    this.emit();
  }

  undo(): string | null {
    const last = this.undoStack.pop();
    if (!last) return null;
    const present = new Set<string>();
    const restored: Proposal[] = [];
    for (const p of this.state.data.proposals) {
      present.add(p.id);
      if (!last.before.has(p.id)) restored.push(p);
      else if (last.before.get(p.id)) restored.push(last.before.get(p.id)!);
    }
    for (const [id, old] of last.before) if (old && !present.has(id)) restored.push(old);
    this.commit({ proposals: restored });
    this.state = { ...this.state, canUndo: this.undoStack.length > 0 };
    this.emit();
    return last.label;
  }

  /** Rows (proposal + derived analytics fields), memoised on the inputs that affect them. */
  rows(today: ISODate): Row[] {
    const d = this.state.data;
    const key = [d.proposals, d.scoringVersions, d.categories, d.settings, d.employees, today];
    if (this.rowsCache && this.rowsCache.key.every((k, i) => k === key[i])) return this.rowsCache.rows;
    const ctx: AnalyticsContext = { config: this.activeConfig, categories: d.categories, employees: d.employees, settings: d.settings, today };
    const rows = buildRows(d.proposals, ctx);
    this.rowsCache = { key, rows };
    return rows;
  }

  /* ───────────── helpers ───────────── */

  private actor() {
    return this.state.data.settings.simulatedUser || 'Demo User';
  }
  private act(type: ActivityType, summary: string): Activity {
    return { id: uid('act'), at: now(), actor: this.actor(), type, summary };
  }
  private empName(id: string | null) {
    return this.state.data.employees.find((e) => e.id === id)?.displayName ?? 'Unassigned';
  }
  private tagName(id: string) {
    return this.state.data.tags.find((t) => t.id === id)?.name ?? id;
  }
  private category(id: string): Category | undefined {
    return this.state.data.categories.find((c) => c.id === id);
  }
  private nextOrder(assigneeId: string, proposals = this.state.data.proposals) {
    const mine = proposals.filter((p) => p.assigneeId === assigneeId && p.status === 'active');
    return mine.length ? Math.max(...mine.map((p) => p.order)) + 1 : 0;
  }
  private mapProposals(fn: (p: Proposal) => Proposal) {
    return this.state.data.proposals.map(fn);
  }
  get(id: string) {
    return this.state.data.proposals.find((p) => p.id === id);
  }

  /** Describe the differences between two versions of a proposal as activity entries. */
  private diffActivity(prev: Proposal, next: Proposal): Activity[] {
    const out: Activity[] = [];
    if (prev.assigneeId !== next.assigneeId) out.push(this.act('assigned', `Reassigned from ${this.empName(prev.assigneeId)} to ${this.empName(next.assigneeId)}`));
    if (prev.dueDate !== next.dueDate) out.push(this.act('dueDate', `Due date changed from ${fmtDate(prev.dueDate, true)} to ${fmtDate(next.dueDate, true)}`));
    if (prev.kickoffDate !== next.kickoffDate) out.push(this.act('dates', `Kickoff date changed to ${fmtDate(next.kickoffDate, true)}`));
    if (prev.planningStartDate !== next.planningStartDate) out.push(this.act('dates', `Planning start date changed to ${fmtDate(next.planningStartDate, true)}`));
    if (prev.completedDate !== next.completedDate && prev.status === next.status && next.status === 'completed')
      out.push(this.act('dates', `Completion date changed to ${fmtDate(next.completedDate, true)}`));
    if (prev.category !== next.category) out.push(this.act('category', `Category changed to ${this.category(next.category)?.name ?? next.category}`));
    const added = next.tagIds.filter((t) => !prev.tagIds.includes(t) && t !== REFRESH_TAG_ID);
    const removed = prev.tagIds.filter((t) => !next.tagIds.includes(t) && t !== REFRESH_TAG_ID);
    if (added.length || removed.length) {
      const parts = [];
      if (added.length) parts.push(`added ${added.map((t) => this.tagName(t)).join(', ')}`);
      if (removed.length) parts.push(`removed ${removed.map((t) => this.tagName(t)).join(', ')}`);
      out.push(this.act('tags', `Tags ${parts.join('; ')}`));
    }
    if (prev.isRefresh !== next.isRefresh) out.push(this.act('refresh', next.isRefresh ? 'Designated as a refresh' : 'Refresh designation removed'));
    if (JSON.stringify(prev.complexity) !== JSON.stringify(next.complexity)) {
      const cat = this.category(next.category);
      const r = computeComplexity(next.complexity, this.activeConfig, cat);
      out.push(this.act('complexity', r.complete ? `Complexity updated → ${r.rounded} (${r.tier?.code})` : 'Complexity inputs updated (assessment incomplete)'));
    }
    if (prev.firstPass.status !== next.firstPass.status || prev.firstPass.reason !== next.firstPass.reason)
      out.push(this.act('firstPass', next.firstPass.status === 'accurate' ? 'Marked first-pass accurate' : `Corrections required${next.firstPass.reason ? `: ${next.firstPass.reason}` : ''}`));
    if ((prev.deliveryException?.reason ?? null) !== (next.deliveryException?.reason ?? null))
      out.push(this.act('exception', next.deliveryException ? `Delivery exception recorded: ${next.deliveryException.reason}` : 'Delivery exception removed'));
    if (prev.bpNumber !== next.bpNumber || prev.partNumber !== next.partNumber) out.push(this.act('edited', 'Identifiers updated'));
    return out;
  }

  /** Keep the Refresh tag and the dedicated refresh designation in sync. */
  private syncRefresh(prev: Proposal | null, next: Proposal): Proposal {
    const hasTag = next.tagIds.includes(REFRESH_TAG_ID);
    const tagChanged = prev ? prev.tagIds.includes(REFRESH_TAG_ID) !== hasTag : false;
    const flagChanged = prev ? prev.isRefresh !== next.isRefresh : false;
    if (tagChanged && !flagChanged) return { ...next, isRefresh: hasTag };
    if (next.isRefresh && !hasTag) return { ...next, tagIds: [...next.tagIds, REFRESH_TAG_ID] };
    if (!next.isRefresh && hasTag) return { ...next, tagIds: next.tagIds.filter((t) => t !== REFRESH_TAG_ID) };
    return next;
  }

  /* ───────────── proposal actions ───────────── */

  createProposal(input: Partial<Proposal> & Pick<Proposal, 'bpNumber' | 'category' | 'assigneeId'>, firstNote?: string): string {
    const id = uid('p');
    const ts = now();
    let p: Proposal = {
      id,
      bpNumber: input.bpNumber.trim(),
      category: input.category,
      assigneeId: input.assigneeId,
      order: this.nextOrder(input.assigneeId),
      status: 'active',
      kickoffDate: input.kickoffDate ?? todayISO(),
      planningStartDate: input.planningStartDate ?? null,
      dueDate: input.dueDate ?? null,
      completedDate: null,
      completedBy: null,
      partNumber: input.partNumber?.trim() ?? '',
      tagIds: input.tagIds ?? [],
      isRefresh: input.isRefresh ?? false,
      originalId: input.originalId ?? null,
      complexity: input.complexity ?? emptyComplexity(),
      complexitySnapshot: null,
      firstPass: { status: this.state.data.settings.defaultFirstPass },
      deliveryException: null,
      notes: firstNote?.trim() ? [{ id: uid('n'), at: ts, author: this.actor(), text: firstNote.trim(), pinned: false }] : [],
      activity: [this.act('created', input.isRefresh ? `Refresh created for ${input.bpNumber}` : `Proposal created and assigned to ${this.empName(input.assigneeId)}`)],
      createdAt: ts,
      updatedAt: ts,
      source: 'user',
    };
    p = this.syncRefresh(null, p);
    this.commit({ proposals: [...this.state.data.proposals, p] }, { undo: `Create ${p.bpNumber}` });
    return id;
  }

  updateProposal(id: string, patch: Partial<Proposal>, opts: { undo?: string } = {}) {
    const prev = this.get(id);
    if (!prev) return;
    let next: Proposal = { ...prev, ...patch };
    if (patch.assigneeId && patch.assigneeId !== prev.assigneeId && next.status === 'active' && patch.order == null) {
      next.order = this.nextOrder(patch.assigneeId);
    }
    next = this.syncRefresh(prev, next);
    const acts = this.diffActivity(prev, next);
    next = { ...next, activity: [...prev.activity, ...acts], updatedAt: now() };
    this.commit({ proposals: this.mapProposals((p) => (p.id === id ? next : p)) }, { undo: opts.undo ?? `Edit ${prev.bpNumber}` });
  }

  bulkUpdate(ids: string[], patch: (p: Proposal) => Partial<Proposal>, label: string) {
    const set = new Set(ids);
    const proposals = this.mapProposals((p) => {
      if (!set.has(p.id)) return p;
      let next = this.syncRefresh(p, { ...p, ...patch(p) });
      if (next.assigneeId !== p.assigneeId && next.status === 'active') next.order = 1000 + p.order;
      next = { ...next, activity: [...p.activity, ...this.diffActivity(p, next)], updatedAt: now() };
      return next;
    });
    this.commit({ proposals: this.renumber(proposals) }, { undo: label });
  }

  private renumber(proposals: Proposal[]): Proposal[] {
    const buckets = new Map<string, Proposal[]>();
    for (const p of proposals) if (p.status === 'active') buckets.set(p.assigneeId, [...(buckets.get(p.assigneeId) ?? []), p]);
    const orders = new Map<string, number>();
    for (const list of buckets.values()) list.sort((a, b) => a.order - b.order).forEach((p, i) => orders.set(p.id, i));
    return proposals.map((p) => (orders.has(p.id) && orders.get(p.id) !== p.order ? { ...p, order: orders.get(p.id)! } : p));
  }

  /** Drag-and-drop: move to `assigneeId` at `index` (within that bucket's active list). */
  moveProposal(id: string, assigneeId: string, index: number) {
    const prev = this.get(id);
    if (!prev) return;
    const target = this.state.data.proposals
      .filter((p) => p.assigneeId === assigneeId && p.status === 'active' && p.id !== id)
      .sort((a, b) => a.order - b.order);
    const clamped = Math.max(0, Math.min(index, target.length));
    const moved: Proposal = { ...prev, assigneeId };
    target.splice(clamped, 0, moved);
    const orderMap = new Map(target.map((p, i) => [p.id, i]));
    const reassigned = prev.assigneeId !== assigneeId;
    const acts = reassigned ? this.diffActivity(prev, moved) : [];
    let proposals = this.mapProposals((p) => {
      if (p.id === id) return { ...moved, order: orderMap.get(id)!, activity: [...prev.activity, ...acts], updatedAt: reassigned ? now() : p.updatedAt };
      if (orderMap.has(p.id) && orderMap.get(p.id) !== p.order) return { ...p, order: orderMap.get(p.id)! };
      return p;
    });
    if (reassigned) proposals = this.renumber(proposals);
    this.commit({ proposals }, { undo: reassigned ? `Move ${prev.bpNumber} to ${this.empName(assigneeId)}` : `Reorder ${prev.bpNumber}` });
  }

  completeProposal(id: string, completedDate?: ISODate) {
    const prev = this.get(id);
    if (!prev || prev.status === 'completed') return;
    const date = completedDate ?? prev.completedDate ?? todayISO();
    const result = computeComplexity(prev.complexity, this.activeConfig, this.category(prev.category));
    const next: Proposal = {
      ...prev,
      status: 'completed',
      completedDate: date,
      completedBy: prev.assigneeId,
      complexitySnapshot: snapshotFrom(result, now()),
      activity: [...prev.activity, this.act('completed', `Marked complete (${fmtDate(date, true)})${result.complete ? ` — complexity finalised under scoring v${this.activeConfig.version}` : ''}`)],
      updatedAt: now(),
    };
    this.commit({ proposals: this.renumber(this.mapProposals((p) => (p.id === id ? next : p))) }, { undo: `Complete ${prev.bpNumber}` });
  }

  reopenProposal(id: string) {
    const prev = this.get(id);
    if (!prev || prev.status !== 'completed') return;
    const next: Proposal = {
      ...prev,
      status: 'active',
      completedDate: null,
      completedBy: null,
      complexitySnapshot: null,
      // A delivery exception documents a specific completion, so it does not carry over.
      deliveryException: null,
      order: this.nextOrder(prev.assigneeId),
      activity: [
        ...prev.activity,
        this.act('reopened', `Reopened (previously completed ${fmtDate(prev.completedDate, true)})`),
        ...(prev.deliveryException ? [this.act('exception', `Delivery exception cleared on reopen (was: ${prev.deliveryException.reason})`)] : []),
      ],
      updatedAt: now(),
    };
    this.commit({ proposals: this.mapProposals((p) => (p.id === id ? next : p)) }, { undo: `Reopen ${prev.bpNumber}` });
  }

  createRefresh(originalId: string, opts: { assigneeId: string; kickoffDate: ISODate; dueDate: ISODate | null; note?: string }): string | null {
    const o = this.get(originalId);
    if (!o) return null;
    const id = this.createProposal(
      {
        bpNumber: o.bpNumber,
        category: o.category,
        assigneeId: opts.assigneeId,
        kickoffDate: opts.kickoffDate,
        dueDate: opts.dueDate,
        planningStartDate: o.category === 'repairs' ? opts.kickoffDate : null,
        partNumber: o.partNumber,
        tagIds: o.tagIds.filter((t) => !['tag-material-submitted', 'tag-hot'].includes(t)),
        isRefresh: true,
        originalId: o.id,
        complexity: structuredClone(o.complexity),
      },
      opts.note,
    );
    // Record the link on the original as well.
    const orig = this.get(originalId)!;
    this.commit({
      proposals: this.mapProposals((p) => (p.id === originalId ? { ...orig, activity: [...orig.activity, this.act('refresh', `Refresh requested (${o.bpNumber})`)] } : p)),
    });
    return id;
  }

  recalculateComplexity(id: string) {
    const prev = this.get(id);
    if (!prev || prev.status !== 'completed') return;
    const r = computeComplexity(prev.complexity, this.activeConfig, this.category(prev.category));
    const snap = snapshotFrom(r, now());
    const was = prev.complexitySnapshot;
    this.commit(
      {
        proposals: this.mapProposals((p) =>
          p.id === id
            ? {
                ...prev,
                complexitySnapshot: snap,
                activity: [...prev.activity, this.act('recalculated', `Complexity recalculated under scoring v${this.activeConfig.version}: ${was ? `${was.rounded} (${was.tier}, v${was.configVersion})` : 'unassessed'} → ${snap ? `${snap.rounded} (${snap.tier})` : 'incomplete'}`)],
                updatedAt: now(),
              }
            : p,
        ),
      },
      { undo: `Recalculate ${prev.bpNumber}` },
    );
  }

  setException(id: string, exc: Omit<DeliveryException, 'recordedAt' | 'recordedBy'> | null) {
    this.updateProposal(id, { deliveryException: exc ? { ...exc, recordedAt: now(), recordedBy: this.actor() } : null });
  }

  setFirstPass(id: string, fp: FirstPass) {
    this.updateProposal(id, { firstPass: fp });
  }

  deleteProposal(id: string) {
    const prev = this.get(id);
    if (!prev) return;
    this.commit({ proposals: this.renumber(this.state.data.proposals.filter((p) => p.id !== id)) }, { undo: `Delete ${prev.bpNumber}` });
  }

  /* ───────────── notes ───────────── */

  addNote(id: string, text: string) {
    const p = this.get(id);
    if (!p || !text.trim()) return;
    const note: Note = { id: uid('n'), at: now(), author: this.actor(), text: text.trim(), pinned: false };
    this.commit({ proposals: this.mapProposals((x) => (x.id === id ? { ...x, notes: [...x.notes, note], updatedAt: now() } : x)) }, { undo: 'Add note' });
  }

  editNote(id: string, noteId: string, text: string) {
    this.commit(
      { proposals: this.mapProposals((x) => (x.id === id ? { ...x, notes: x.notes.map((n) => (n.id === noteId ? { ...n, text: text.trim(), editedAt: now() } : n)), updatedAt: now() } : x)) },
      { undo: 'Edit note' },
    );
  }

  togglePin(id: string, noteId: string) {
    this.commit({ proposals: this.mapProposals((x) => (x.id === id ? { ...x, notes: x.notes.map((n) => (n.id === noteId ? { ...n, pinned: !n.pinned } : n)) } : x)) });
  }

  deleteNote(id: string, noteId: string) {
    this.commit({ proposals: this.mapProposals((x) => (x.id === id ? { ...x, notes: x.notes.filter((n) => n.id !== noteId) } : x)) }, { undo: 'Delete note' });
  }

  /* ───────────── employees ───────────── */

  addEmployee(e: Omit<Employee, 'id' | 'order' | 'active'>) {
    const employees = this.state.data.employees;
    const emp: Employee = { ...e, id: uid('emp'), order: employees.length ? Math.max(...employees.map((x) => x.order)) + 1 : 0, active: true };
    this.commit({ employees: [...employees, emp] });
    return emp.id;
  }
  updateEmployee(id: string, patch: Partial<Employee>) {
    this.commit({ employees: this.state.data.employees.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  }
  reorderEmployees(ids: string[]) {
    const pos = new Map(ids.map((id, i) => [id, i]));
    this.commit({ employees: this.state.data.employees.map((e) => (pos.has(e.id) ? { ...e, order: pos.get(e.id)! } : e)) });
  }

  /* ───────────── tags ───────────── */

  addTag(name: string, color: string) {
    const tags = this.state.data.tags;
    const t: Tag = { id: uid('tag'), name: name.trim(), color, order: tags.length, archived: false };
    this.commit({ tags: [...tags, t] });
    return t.id;
  }
  updateTag(id: string, patch: Partial<Tag>) {
    this.commit({ tags: this.state.data.tags.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  }
  reorderTags(ids: string[]) {
    const pos = new Map(ids.map((id, i) => [id, i]));
    this.commit({ tags: this.state.data.tags.map((t) => (pos.has(t.id) ? { ...t, order: pos.get(t.id)! } : t)) });
  }

  /* ───────────── categories / settings / scoring ───────────── */

  updateCategory(id: string, patch: Partial<Category>) {
    this.commit({ categories: this.state.data.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  }

  updateSettings(patch: Partial<Settings>) {
    this.commit({ settings: { ...this.state.data.settings, ...patch } });
  }

  /** Activate a new scoring configuration version. Invalid configurations are refused. */
  activateScoring(draft: ComplexityConfig, note: string): { ok: boolean; issues: string[]; version?: number } {
    const issues = validateScoringConfig(draft).map((i) => i.message);
    if (issues.length) return { ok: false, issues };
    const version = this.activeConfig.version + 1;
    const cfg: ComplexityConfig = { ...structuredClone(draft), version, createdAt: now(), note: note.trim() || `Version ${version}` };
    this.commit({ scoringVersions: [...this.state.data.scoringVersions, cfg] });
    return { ok: true, issues: [], version };
  }

  /** Explicit, controlled recalculation of completed proposals under the active configuration. */
  recalculateAllCompleted(): number {
    const cfg = this.activeConfig;
    let count = 0;
    const proposals = this.mapProposals((p) => {
      if (p.status !== 'completed' || p.complexitySnapshot?.configVersion === cfg.version) return p;
      const snap = snapshotFrom(computeComplexity(p.complexity, cfg, this.category(p.category)), now());
      // Completed without a full assessment and still incomplete: nothing to recalculate.
      if (!snap && !p.complexitySnapshot) return p;
      count++;
      return { ...p, complexitySnapshot: snap, activity: [...p.activity, this.act('recalculated', `Complexity recalculated under scoring v${cfg.version}`)] };
    });
    if (count) this.commit({ proposals }, { undo: 'Recalculate completed proposals' });
    return count;
  }

  /* ───────────── data management ───────────── */

  importProposals(list: Proposal[]) {
    const proposals = [...this.state.data.proposals];
    for (const p of list) {
      proposals.push(this.syncRefresh(null, { ...p, order: this.nextOrder(p.assigneeId, proposals) }));
    }
    this.commit({ proposals }, { undo: `Import ${list.length} proposals` });
  }

  replaceAll(data: AppData) {
    this.undoStack = [];
    this.commit({ ...data });
  }

  async resetDemo() {
    this.undoStack = [];
    const data = generateSeed(todayISO());
    if (this.repo) await this.repo.clear();
    this.commit({ ...data });
    await this.flush();
  }
}

export const store = new Store();

export function useStore<T>(selector: (s: StoreState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

export function useData<T>(selector: (d: AppData) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState().data));
}

/** Derived rows for analytics. Stable reference until underlying data changes. */
export function useRows(): Row[] {
  const today = useToday();
  return useSyncExternalStore(store.subscribe, () => store.rows(today));
}

export function useActiveConfig(): ComplexityConfig {
  return useSyncExternalStore(store.subscribe, () => store.activeConfig);
}

/** Today's date; ticks over at midnight so overdue flags and YTD periods stay current. */
let currentDay = todayISO();
const dayListeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  setInterval(() => {
    const d = todayISO();
    if (d !== currentDay) {
      currentDay = d;
      dayListeners.forEach((l) => l());
    }
  }, 60_000);
}
export function useToday(): ISODate {
  return useSyncExternalStore(
    (l) => {
      dayListeners.add(l);
      return () => dayListeners.delete(l);
    },
    () => currentDay,
  );
}

export function useEmployeeMap() {
  const employees = useData((d) => d.employees);
  return useMemoMap(employees);
}

const mapCache = new WeakMap<Employee[], Map<string, Employee>>();
function useMemoMap(list: Employee[]) {
  let m = mapCache.get(list);
  if (!m) {
    m = new Map(list.map((e) => [e.id, e]));
    mapCache.set(list, m);
  }
  return m;
}
