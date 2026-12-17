import { seedAgreements, seedSources } from './seedAgreements';
import { addBusinessDays, addDays, diffDays, fmtDate, isWeekend, parseISO } from '../domain/dates';
import {
  DEFAULT_CATEGORIES,
  DEFAULT_EMPLOYEES,
  DEFAULT_SETTINGS,
  DEFAULT_TAGS,
  EXCEPTION_REASONS,
  CORRECTION_REASONS,
  REFRESH_TAG_ID,
  defaultScoringConfig,
} from '../domain/defaults';
import { computeComplexity, emptyComplexity, snapshotFrom } from '../domain/scoring';
import type { ActionTask, Activity, AppData, CategoryId, ChecklistItem, ComplexityInputs, Employee, ISODate, Note, Proposal, Score } from '../domain/types';

/**
 * Deterministic synthetic data generator. Same seed + same anchor date → identical dataset.
 * All B&P numbers, part numbers, notes and outcomes are fictional.
 */

export const SCHEMA_VERSION = 4;
export const DEFAULT_SEED = 20261202;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const pick = <T,>(r: Rng, arr: readonly T[]): T => arr[Math.floor(r() * arr.length)];
function weighted<T>(r: Rng, items: readonly [T, number][]): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of items) {
    x -= w;
    if (x <= 0) return v;
  }
  return items[items.length - 1][0];
}
const clampScore = (n: number): Score => Math.min(5, Math.max(1, Math.round(n))) as Score;
const between = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));

function weekdayOnOrAfter(d: ISODate): ISODate {
  let cur = d;
  while (isWeekend(cur)) cur = addDays(cur, 1);
  return cur;
}

function stamp(d: ISODate, r: Rng): string {
  const dt = parseISO(d);
  dt.setUTCHours(13 + between(r, 0, 8), between(r, 0, 59));
  return dt.toISOString();
}

const NOTE_LIBRARY: Record<string, string[]> = {
  start: [
    'Kickoff complete. BOM received from Planning; reviewing scope.',
    'RFQ sent to suppliers for priced line items.',
    'Pulled historical pricing for repeat line items; gaps flagged for RFQ.',
  ],
  mid: [
    'Awaiting supplier responses — two of five quotes returned.',
    'Engineering support requested for obsolete line items.',
    'SVR submitted for review on alternate parts.',
    'Awaiting PM clarification on quantity breaks.',
    'Updated pricing requested from supplier; prior quote expired.',
    'Supplier onboarding paperwork started for new source.',
    'CCA order form drafted and sent to Engineering.',
  ],
  end: [
    'Proposal submitted for internal audit.',
    'Material submitted. Package handed to Pricing.',
    'Final pricing reconciled against quotes; ready for submission.',
  ],
  refresh: ['Refresh requested due to expired supplier quotations.', 'Customer requested refreshed pricing; reusing prior BOM.'],
  late: ['Supplier response delayed; due date at risk.', 'Waiting on Engineering disposition before pricing can close.'],
};

const CATEGORY_WEIGHTS: [CategoryId, number][] = [
  ['spares', 0.4],
  ['repairs', 0.25],
  ['production', 0.21],
  ['nuclear', 0.14],
];

const CATEGORY_BIAS: Record<CategoryId, number> = { spares: -0.04, repairs: -0.1, production: 0.14, nuclear: 0.1 };

/** Employee traits create realistic, non-uniform performance. */
const TRAITS: Record<string, { share: number; speed: number; punctual: number; accuracy: number; complexityBias: number }> = {
  'emp-emily': { share: 0.37, speed: 0.95, punctual: 0.9, accuracy: 0.95, complexityBias: 0.06 },
  'emp-giselle': { share: 0.35, speed: 0.88, punctual: 0.86, accuracy: 0.92, complexityBias: -0.02 },
  'emp-jay': { share: 0.28, speed: 1.05, punctual: 0.8, accuracy: 0.9, complexityBias: -0.05 },
};

function partNumber(r: Rng): string {
  const prefix = pick(r, ['SYN', 'DMO', 'XPN', 'TST']);
  return `${prefix}-${between(r, 10000, 99999)}-${String(between(r, 1, 99)).padStart(2, '0')}`;
}

function countForScore(r: Rng, score: Score, kind: 'lineItems' | 'commodity'): number {
  const ranges =
    kind === 'lineItems'
      ? [[3, 49], [50, 100], [101, 750], [751, 1000], [1001, 1800]]
      : [[1, 2], [3, 4], [5, 6], [7, 9], [10, 14]];
  const [a, b] = ranges[score - 1];
  return between(r, a, b);
}

export function generateSeed(anchor: ISODate, seed = DEFAULT_SEED): AppData {
  const r = mulberry32(seed);
  const createdAt = `${anchor}T12:00:00.000Z`;
  const config = defaultScoringConfig(`${addDays(anchor, -420)}T12:00:00.000Z`);
  const employees = DEFAULT_EMPLOYEES.map((e) => ({ ...e }));
  const categories = DEFAULT_CATEGORIES.map((c) => ({ ...c, criteria: [...c.criteria] }));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const tagIds = new Set(DEFAULT_TAGS.map((t) => t.id));
  const tag = (name: string) => {
    const id = 'tag-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    return tagIds.has(id) ? id : null;
  };

  const proposals: Proposal[] = [];
  const startDate = addDays(anchor, -410);
  let seq = 0;
  let bpSeq = 310;
  const completedPool: Proposal[] = [];

  // Walk week by week, generating a varying number of kickoffs per week.
  for (let week = 0; ; week++) {
    const weekStart = addDays(startDate, week * 7);
    if (weekStart > addDays(anchor, -1)) break;
    const monthIdx = parseISO(weekStart).getUTCMonth();
    const seasonal = 1 + 0.22 * Math.sin(((monthIdx + 2) / 12) * Math.PI * 2) + (monthIdx === 11 ? -0.25 : 0);
    // Recent weeks carry a growing backlog so the board has a realistic active workload.
    const backlog = diffDays(weekStart, anchor) < 45 ? 1.75 : 1;
    const n = Math.max(2, Math.round((5.6 + (r() - 0.5) * 3.2) * seasonal * backlog));

    for (let i = 0; i < n; i++) {
      const kickoff = weekdayOnOrAfter(addDays(weekStart, between(r, 0, 6)));
      if (kickoff >= anchor) continue;
      seq++;
      const id = `p-${String(seq).padStart(4, '0')}`;

      // Refresh of an earlier completed proposal?
      const refreshCandidates = completedPool.filter((o) => o.completedDate && diffDays(o.completedDate, kickoff) > 10 && diffDays(o.completedDate, kickoff) < 200);
      const isRefresh = refreshCandidates.length > 4 && r() < 0.12;
      const original = isRefresh ? pick(r, refreshCandidates) : null;

      const category: CategoryId = original ? original.category : weighted(r, CATEGORY_WEIGHTS);
      const assigneeId = weighted(r, employees.map((e) => [e.id, TRAITS[e.id].share] as [string, number]));
      const trait = TRAITS[assigneeId];

      // Latent complexity 0–1, shaped so every tier appears with C2/C3 most common.
      const latent = Math.min(1, Math.max(0, (r() + r() + r()) / 3 + CATEGORY_BIAS[category] + trait.complexityBias + (r() < 0.07 ? 0.3 : 0) - (r() < 0.07 ? 0.3 : 0)));
      const noise = () => (r() - 0.5) * 1.6;
      const sLine = clampScore(1 + latent * 4 + noise());
      const sComm = clampScore(1 + latent * 4 + noise());
      const sSupp = clampScore(1 + latent * 3.4 + noise());
      const sObs = clampScore(1 + latent * 4 + noise());
      const sOther = clampScore(1 + latent * 3.2 + noise());
      const cat = catById.get(category)!;
      const rangeBoms = cat.rangeBomsApply ? (r() < 0.55 ? between(r, 0, 1) : between(r, 2, latent > 0.6 ? 9 : 6)) : null;

      const complexity: ComplexityInputs = {
        lineItemCount: r() < 0.85 ? countForScore(r, sLine, 'lineItems') : null,
        commodityGroupCount: r() < 0.75 ? countForScore(r, sComm, 'commodity') : null,
        rangeBoms,
        scores: { lineItems: sLine, commodity: sComm, supplier: sSupp, obsolescence: sObs, otherEng: sOther },
      };

      const planningStart = category === 'repairs' && r() > 0.04 ? addDays(kickoff, -between(r, 1, 6)) : null;
      const plannedBD = Math.round(6 + latent * 18 + (r() - 0.5) * 6);
      const due = addBusinessDays(kickoff, Math.max(4, plannedBD));

      // Actual effort vs. plan: most land on time, some slip.
      const slip = r() > trait.punctual ? 1.1 + r() * 0.5 : 0.62 + r() * 0.4;
      const actualBD = Math.max(2, Math.round(plannedBD * slip * trait.speed));
      let completedDate: ISODate | null = addBusinessDays(kickoff, actualBD);
      // A few proposals stall well past their due date.
      const stalled = r() < 0.03;
      if (stalled) completedDate = addDays(completedDate, between(r, 15, 35));
      const completed = completedDate < anchor;

      const scored = completed ? r() > 0.06 : diffDays(kickoff, anchor) > 6 ? r() > 0.3 : r() > 0.65;
      if (!scored) {
        complexity.scores = emptyComplexity().scores;
        complexity.lineItemCount = r() < 0.5 ? complexity.lineItemCount : null;
        complexity.commodityGroupCount = null;
        if (r() < 0.6) complexity.rangeBoms = null;
        if (complexity.lineItemCount != null) complexity.scores.lineItems = null;
      }

      const p: Proposal = {
        id,
        bpNumber: original ? original.bpNumber : `B&P-${kickoff.slice(2, 4)}-${String(bpSeq++).padStart(4, '0')}`,
        category,
        assigneeId,
        order: 0,
        status: completed ? 'completed' : 'active',
        kickoffDate: kickoff,
        planningStartDate: planningStart,
        dueDate: due,
        completedDate: completed ? completedDate : null,
        completedBy: completed ? assigneeId : null,
        collaboratorIds: [],
        partNumber: original ? original.partNumber : partNumber(r),
        tagIds: [],
        isRefresh,
        originalId: original ? original.id : null,
        complexity,
        complexitySnapshot: null,
        firstPass: { status: 'accurate' },
        deliveryException: null,
        rounds: [],
        checklist: [],
        notes: [],
        activity: [],
        createdAt: stamp(kickoff, r),
        updatedAt: stamp(completed ? (completedDate as string) : kickoff, r),
        source: 'seed',
      };

      // Tags derived from the work itself, plus a few operational flags.
      const t = new Set<string>();
      const add = (name: string) => {
        const tid = tag(name);
        if (tid) t.add(tid);
      };
      if (category === 'repairs' && r() < 0.5) add('Repairs');
      if (category === 'production' && r() < 0.5) add('Production');
      if (category === 'nuclear' && r() < 0.6) add('Commercial Nuclear');
      if (scored) {
        if (sObs >= 3) add(r() < 0.7 ? 'SVR' : 'Engineering');
        if (sObs === 5) add('ECO');
        if (sOther >= 3) add(r() < 0.5 ? 'CCA' : 'Order Form');
        if (sSupp >= 4) add('Supplier Onboarding');
      }
      if ((rangeBoms ?? 0) >= 2) add('Ranges');
      if (r() < 0.05) add('Audit');
      if (r() < 0.04) add(pick(r, ['Broker', 'CFM / GFE', 'Dock Pack', 'ROM', 'SBP', 'TINA', 'Prototype', 'Various']));
      if (completed && r() < 0.35) add('Material Submitted');
      if (!completed && r() < 0.14) add('Hot');
      if (!completed && r() < 0.08) add('On Hold with PM');
      if (!completed && r() < 0.1) add('Review Needed');
      if (isRefresh) t.add(REFRESH_TAG_ID);
      p.tagIds = [...t];

      const activity: Activity[] = [
        { id: `${id}-a1`, at: p.createdAt, actor: employees.find((e) => e.id === assigneeId)!.displayName, type: 'created', summary: isRefresh ? `Refresh created from ${p.bpNumber}` : 'Proposal created' },
      ];

      if (completed) {
        if (r() > trait.accuracy) {
          p.firstPass = { status: 'corrections', reason: pick(r, CORRECTION_REASONS) };
        }
        const late = completedDate! > due;
        if (late && r() < 0.42) {
          p.deliveryException = {
            reason: pick(r, EXCEPTION_REASONS),
            recordedAt: stamp(completedDate!, r),
            recordedBy: employees.find((e) => e.id === assigneeId)!.displayName,
          };
          activity.push({ id: `${id}-a3`, at: p.deliveryException.recordedAt, actor: p.deliveryException.recordedBy, type: 'exception', summary: `Delivery exception recorded: ${p.deliveryException.reason}` });
        }
        const res = computeComplexity(complexity, config, cat);
        p.complexitySnapshot = snapshotFrom(res, stamp(completedDate!, r));
        activity.push({ id: `${id}-a2`, at: stamp(completedDate!, r), actor: employees.find((e) => e.id === assigneeId)!.displayName, type: 'completed', summary: 'Marked complete' });
        completedPool.push(p);
      }

      // Notes for a majority of proposals; more on complex or late work.
      const author = employees.find((e) => e.id === assigneeId)!.displayName;
      const lastDay = completed ? (completedDate as string) : addDays(anchor, -1);
      const span = Math.max(1, diffDays(kickoff, lastDay));
      const noteCount = r() < 0.3 ? 0 : between(r, 1, latent > 0.55 ? 4 : 2);
      const notes: Note[] = [];
      for (let k = 0; k < noteCount; k++) {
        const pool = k === 0 ? (isRefresh ? NOTE_LIBRARY.refresh : NOTE_LIBRARY.start) : k === noteCount - 1 && completed ? NOTE_LIBRARY.end : NOTE_LIBRARY.mid;
        const day = addDays(kickoff, Math.round((span * (k + 0.5)) / Math.max(1, noteCount)));
        notes.push({ id: `${id}-n${k + 1}`, at: stamp(day, r), author, text: pick(r, pool), pinned: false });
      }
      if (!completed && due < anchor && r() < 0.8) {
        notes.push({ id: `${id}-nl`, at: stamp(addDays(anchor, -1), r), author, text: pick(r, NOTE_LIBRARY.late), pinned: r() < 0.5 });
      }
      if (notes.length > 2 && r() < 0.25) notes[0].pinned = true;
      p.notes = notes;
      p.activity = activity.sort((a, b) => a.at.localeCompare(b.at));
      proposals.push(p);
    }
  }

  // Extra attributes use their own generator so the base dataset stays identical.
  const r2 = mulberry32(seed + 7);
  foldRefreshes(proposals, r2, employees);
  addCollaborators(proposals, r2, employees.map((e) => e.id));

  // Guarantee a realistic handful of overdue active work (oldest kickoffs slip past due).
  const activeOldest = proposals.filter((p) => p.status === 'active').sort((a, b) => a.kickoffDate!.localeCompare(b.kickoffDate!));
  let overdue = activeOldest.filter((p) => p.dueDate! < anchor).length;
  for (const p of activeOldest) {
    if (overdue >= 5) break;
    if (p.dueDate! < anchor) continue;
    const candidate = addDays(anchor, -between(r, 1, 9));
    if (candidate > addDays(p.kickoffDate!, 4)) {
      p.dueDate = candidate;
      overdue++;
    }
  }

  const tasks = seedTasks(anchor, employees);

  // Bucket ordering: active by due date per assignee (miscellaneous items after proposals).
  for (const e of employees) {
    const mine = proposals.filter((p) => p.assigneeId === e.id && p.status === 'active');
    mine.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
    mine.forEach((p, i) => (p.order = i));
    tasks.filter((t) => t.assigneeId === e.id && t.status === 'active').forEach((t, i) => (t.order = mine.length + i));
  }

  return {
    employees,
    categories,
    tags: DEFAULT_TAGS.map((t) => ({ ...t })),
    proposals,
    tasks,
    agreements: seedAgreements(anchor, employees),
    sources: seedSources(anchor, employees),
    scoringVersions: [config],
    settings: { ...DEFAULT_SETTINGS, holidays: [] },
    meta: { schemaVersion: SCHEMA_VERSION, seededAt: createdAt, seedAnchor: anchor, seed, ltaSamples: true },
  };
}


/**
 * Refreshes live on the original record: each refresh archives the previous round and takes over
 * the card with its own dates and outcome. Generated refreshes that would overlap an unfinished
 * round of the same proposal are dropped.
 */
function foldRefreshes(proposals: Proposal[], r: Rng, employees: Employee[]) {
  const root = new Map<string, string>();
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const refreshes = proposals.filter((p) => p.isRefresh).sort((a, b) => a.kickoffDate!.localeCompare(b.kickoffDate!));
  const drop = new Set<string>();
  for (const R of refreshes) {
    let oid = R.originalId!;
    while (root.has(oid)) oid = root.get(oid)!;
    const O = byId.get(oid);
    drop.add(R.id);
    if (!O || O.status !== 'completed' || !O.completedDate || O.completedDate >= R.kickoffDate!) continue;
    root.set(R.id, O.id);
    O.rounds.push({
      isRefresh: O.isRefresh,
      kickoffDate: O.kickoffDate,
      planningStartDate: O.planningStartDate,
      dueDate: O.dueDate,
      completedDate: O.completedDate,
      completedBy: O.completedBy,
      collaboratorIds: [...O.collaboratorIds],
      partNumber: O.partNumber,
      complexitySnapshot: O.complexitySnapshot,
      firstPass: O.firstPass,
      deliveryException: O.deliveryException,
      archivedAt: R.createdAt,
    });
    const actor = employees.find((e) => e.id === R.assigneeId)!.displayName;
    const newPart = r() < 0.3 ? partNumber(r) : O.partNumber;
    const acts: Activity[] = [
      { id: `${R.id}-rf`, at: R.createdAt, actor, type: 'refresh', summary: `Refresh added: requested ${fmtDate(R.kickoffDate, true)}, due ${fmtDate(R.dueDate, true)}` },
    ];
    if (newPart !== O.partNumber) {
      acts.push({ id: `${R.id}-pn`, at: R.createdAt, actor, type: 'partNumber', summary: `Part number changed from ${O.partNumber} to ${newPart}` });
    }
    const keep = R.activity.filter((a) => a.type !== 'created');
    Object.assign(O, {
      assigneeId: R.assigneeId,
      status: R.status,
      isRefresh: true,
      kickoffDate: R.kickoffDate,
      planningStartDate: R.planningStartDate,
      dueDate: R.dueDate,
      completedDate: R.completedDate,
      completedBy: R.completedBy,
      partNumber: newPart,
      complexity: R.complexity,
      complexitySnapshot: R.complexitySnapshot,
      firstPass: R.firstPass,
      deliveryException: R.deliveryException,
      tagIds: [...new Set([...O.tagIds.filter((t) => t !== 'tag-material-submitted'), ...R.tagIds])],
      notes: [...O.notes, ...R.notes.map((n) => ({ ...n, id: `${n.id}-r` }))],
      activity: [...O.activity, ...acts, ...keep.map((a) => ({ ...a, id: `${a.id}-r` }))].sort((a, b) => a.at.localeCompare(b.at)),
      updatedAt: R.updatedAt,
    } satisfies Partial<Proposal>);
  }
  for (let i = proposals.length - 1; i >= 0; i--) if (drop.has(proposals[i].id)) proposals.splice(i, 1);
  for (const p of proposals) p.originalId = null;
}

/** About one in eight proposals is shared with a teammate (a few with two). */
function addCollaborators(proposals: Proposal[], r: Rng, employeeIds: string[]) {
  for (const p of proposals) {
    if (r() >= 0.13) continue;
    const others = employeeIds.filter((id) => id !== p.assigneeId);
    const n = r() < 0.15 ? 2 : 1;
    p.collaboratorIds = others.sort(() => r() - 0.5).slice(0, n);
    const last = p.rounds[p.rounds.length - 1];
    if (last && r() < 0.5) last.collaboratorIds = [...p.collaboratorIds];
  }
}

/** Miscellaneous action items (non-proposal work). All fictional. */
function seedTasks(anchor: ISODate, employees: Employee[]): ActionTask[] {
  const name = (id: string) => employees.find((e) => e.id === id)?.displayName ?? 'Demo User';
  const ck = (id: string, items: [string, boolean][]): ChecklistItem[] => items.map(([text, done], i) => ({ id: `${id}-c${i + 1}`, text, done }));
  const mk = (
    id: string,
    title: string,
    assigneeId: string,
    o: Partial<ActionTask> & { start: number; due?: number | null; done?: number | null; items?: [string, boolean][]; note?: string },
  ): ActionTask => {
    const startDate = addDays(anchor, -o.start);
    const completedDate = o.done != null ? addDays(anchor, -o.done) : null;
    const at = `${startDate}T14:00:00.000Z`;
    return {
      id,
      title,
      details: o.details ?? '',
      assigneeId,
      collaboratorIds: o.collaboratorIds ?? [],
      order: 0,
      status: completedDate ? 'completed' : 'active',
      startDate,
      dueDate: o.due != null ? addDays(anchor, o.due) : null,
      completedDate,
      completedBy: completedDate ? assigneeId : null,
      tagIds: o.tagIds ?? [],
      checklist: o.items ? ck(id, o.items) : [],
      notes: o.note ? [{ id: `${id}-n1`, at, author: name(assigneeId), text: o.note, pinned: false }] : [],
      activity: [
        { id: `${id}-a1`, at, actor: name(assigneeId), type: 'created', summary: `Action item created for ${name(assigneeId)}` },
        ...(completedDate ? [{ id: `${id}-a2`, at: `${completedDate}T16:00:00.000Z`, actor: name(assigneeId), type: 'completed' as const, summary: 'Marked complete' }] : []),
      ],
      createdAt: at,
      updatedAt: completedDate ? `${completedDate}T16:00:00.000Z` : at,
    };
  };
  return [
    mk('task-0001', 'Build B&P Proposal Tracker', 'emp-jay', {
      start: 30,
      details: 'Interim tracker for the team while the ISC Hub is finished and connected to the data marts.',
      collaboratorIds: ['emp-emily'],
      items: [
        ['Action Item Board with drag and drop', true],
        ['Proposal Tracker tabs and CSV import', true],
        ['Analytics with PDF export', true],
        ['Live updates for the whole team', false],
        ['Walk the team through it', false],
      ],
      note: 'Demo is live. Collecting feedback this week.',
    }),
    mk('task-0002', 'Onboard supplier: Synthetic Castings Co.', 'emp-emily', {
      start: 9,
      due: 6,
      tagIds: ['tag-supplier-onboarding'],
      items: [
        ['Send supplier survey', true],
        ['Collect W-9 and quality certificates', false],
        ['Submit vendor setup request', false],
      ],
    }),
    mk('task-0003', 'Quarterly pricing database cleanup', 'emp-giselle', {
      start: 5,
      due: 12,
      details: 'Archive stale quotes older than 18 months and flag expiring agreements.',
      items: [
        ['Export current price list', true],
        ['Mark expired quotes', false],
      ],
    }),
    mk('task-0004', 'Train new hire on proposal workflow', 'emp-giselle', { start: 3, due: null, collaboratorIds: ['emp-jay'] }),
    mk('task-0005', 'Update RFQ email templates', 'emp-emily', { start: 40, done: 26, items: [['Draft new wording', true], ['Review with team', true]] }),
    mk('task-0006', 'Clean up shared drive folder structure', 'emp-jay', { start: 60, done: 44 }),
  ];
}
