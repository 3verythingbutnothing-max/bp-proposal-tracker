import { isValidISO } from './dates';
import { computeComplexity, emptyComplexity, snapshotFrom } from './scoring';
import type { Category, CategoryId, ComplexityConfig, Employee, Proposal, Score, Tag } from './types';

/**
 * Spreadsheet import: column mapping, validation, duplicate detection and refresh hints.
 * Nothing is committed until the user confirms the preview.
 */

export type ImportField =
  | 'bpNumber'
  | 'category'
  | 'assignee'
  | 'kickoff'
  | 'planningStart'
  | 'due'
  | 'completed'
  | 'part'
  | 'lineItems'
  | 'commodity'
  | 'supplier'
  | 'obsolescence'
  | 'otherEng'
  | 'rangeBoms'
  | 'notes'
  | 'tags'
  | 'refresh'
  | 'ignore';

export const IMPORT_FIELDS: { key: ImportField; label: string; aliases: string[] }[] = [
  { key: 'bpNumber', label: 'B&P Number', aliases: ['b p', 'b p number', 'b p #', 'b p no', 'bp', 'bp number', 'bp #', 'bnp', 'bnp number', 'bnp #', 'proposal', 'proposal number'] },
  { key: 'category', label: 'Proposal Category', aliases: ['category', 'proposal category', 'type'] },
  { key: 'assignee', label: 'Assigned To', aliases: ['assigned to', 'assignee', 'owner', 'analyst', 'assigned'] },
  { key: 'kickoff', label: 'Kickoff Date', aliases: ['kickoff', 'kickoff date', 'kick off date', 'start date', 'received'] },
  { key: 'planningStart', label: 'Planning Start Date', aliases: ['planning start', 'planning start date', 'planning date'] },
  { key: 'due', label: 'Due Date', aliases: ['due', 'due date'] },
  { key: 'completed', label: 'Date Completed', aliases: ['date completed', 'completed', 'completion date', 'completed date'] },
  { key: 'part', label: 'Part Number', aliases: ['part number', 'part', 'pn', 'part #'] },
  { key: 'lineItems', label: 'Line Item Score', aliases: ['line item score', 'line items score', 'line items'] },
  { key: 'commodity', label: 'Commodity Group Score', aliases: ['commodity group score', 'commodity score', 'commodity'] },
  { key: 'supplier', label: 'New Supplier Score', aliases: ['new supplier score', 'supplier score', 'supplier'] },
  { key: 'obsolescence', label: 'Obsolescence Score', aliases: ['obsolescence score', 'obsolescence'] },
  { key: 'otherEng', label: 'Other Engineering Support Score', aliases: ['other engineering support score', 'other engineering score', 'other engineering'] },
  { key: 'rangeBoms', label: 'Range BOMs', aliases: ['range boms', 'range bom', 'ranges'] },
  { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'comments', 'status'] },
  { key: 'tags', label: 'Tags', aliases: ['tags', 'tag', 'labels'] },
  { key: 'refresh', label: 'Refresh', aliases: ['refresh', 'is refresh'] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();

export function autoMap(headers: string[]): ImportField[] {
  const used = new Set<ImportField>();
  return headers.map((h) => {
    const n = norm(h);
    const hit = IMPORT_FIELDS.find((f) => !used.has(f.key) && f.aliases.includes(n));
    if (hit) {
      used.add(hit.key);
      return hit.key;
    }
    // Ignore derived columns: they are recalculated.
    return 'ignore';
  });
}

/** Accepts YYYY-MM-DD, M/D/YYYY, M/D/YY and Excel serial day numbers. */
export function parseDate(raw: string): string | null | 'invalid' {
  const s = raw.trim();
  if (!s) return null;
  if ((isValidISO as (x: unknown) => boolean)(s)) return s;
  const us = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (us) {
    const y = us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3]);
    const iso = `${y}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
    return isValidISO(iso) ? iso : 'invalid';
  }
  if (/^\d{5}$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return 'invalid';
}

function parseScore(raw: string): Score | null | 'invalid' {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? (n as Score) : 'invalid';
}

export interface ImportCandidate {
  rowNumber: number;
  proposal: Proposal;
  errors: string[];
  warnings: string[];
  /** Existing record with the same B&P and kickoff date. */
  duplicateOf: string | null;
  /** Existing records with the same B&P (refresh signal). */
  sameBnp: number;
  refreshHint: boolean;
  include: boolean;
}

export function buildCandidates(opts: {
  rows: string[][];
  mapping: ImportField[];
  defaultCategory: CategoryId;
  employees: Employee[];
  categories: Category[];
  tags: Tag[];
  existing: Proposal[];
  config: ComplexityConfig;
  actor: string;
  makeId: () => string;
  now: string;
}): ImportCandidate[] {
  const { rows, mapping, employees, categories, tags, existing } = opts;
  const findEmp = (v: string) => {
    const n = v.trim().toLowerCase();
    if (!n) return undefined;
    return employees.find((e) => [e.displayName, e.fullName, e.initials].some((x) => x.toLowerCase() === n)) ?? employees.find((e) => e.fullName.toLowerCase().startsWith(n));
  };
  const findCat = (v: string) => {
    const n = norm(v);
    return categories.find((c) => norm(c.name) === n || c.id === n || (n === 'nuclear' && c.id === 'nuclear'));
  };
  const out: ImportCandidate[] = [];
  const seenInFile = new Map<string, number>();

  rows.forEach((cells, i) => {
    const get = (f: ImportField) => {
      const idx = mapping.indexOf(f);
      return idx >= 0 ? (cells[idx] ?? '').trim() : '';
    };
    const errors: string[] = [];
    const warnings: string[] = [];
    const bpNumber = get('bpNumber');
    if (!bpNumber) errors.push('Missing B&P number');
    const catRaw = get('category');
    const cat = catRaw ? findCat(catRaw) : categories.find((c) => c.id === opts.defaultCategory);
    if (!cat) errors.push(`Unknown category “${catRaw}”`);
    const empRaw = get('assignee');
    const emp = findEmp(empRaw);
    if (!empRaw) errors.push('Missing Assigned To');
    else if (!emp) errors.push(`Unknown employee “${empRaw}”`);

    const date = (f: ImportField, label: string) => {
      const v = parseDate(get(f));
      if (v === 'invalid') {
        errors.push(`Invalid ${label} “${get(f)}”`);
        return null;
      }
      return v;
    };
    const kickoff = date('kickoff', 'kickoff date');
    const planning = date('planningStart', 'planning start date');
    const due = date('due', 'due date');
    const completed = date('completed', 'completion date');
    if (!kickoff) warnings.push('No kickoff date — excluded from demand trends');
    if (!due) warnings.push('No due date — excluded from on-time delivery');
    if (kickoff && completed && completed < kickoff) errors.push('Completion date is before kickoff');
    if (cat?.usesPlanningStart && !planning) warnings.push('No planning start date — lead time cannot be calculated');

    const complexity = emptyComplexity();
    for (const k of ['lineItems', 'commodity', 'supplier', 'obsolescence', 'otherEng'] as const) {
      const s = parseScore(get(k));
      if (s === 'invalid') warnings.push(`${IMPORT_FIELDS.find((f) => f.key === k)!.label} “${get(k)}” is not 1–5 — left unscored`);
      else complexity.scores[k] = s;
    }
    const rb = get('rangeBoms');
    if (rb) {
      const n = Number(rb);
      if (Number.isFinite(n) && n >= 0) complexity.rangeBoms = Math.floor(n);
      else warnings.push(`Range BOMs “${rb}” is not a number`);
    }
    const missingScores = Object.values(complexity.scores).filter((s) => s == null).length;
    if (missingScores > 0 && missingScores < 5) warnings.push(`${missingScores} complexity score${missingScores > 1 ? 's' : ''} missing — assessment incomplete`);

    const notesText = get('notes');
    const tagNames = get('tags')
      .split(/[;|,]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const tagIds = tagNames.map((n) => tags.find((t) => t.name.toLowerCase() === n.toLowerCase())?.id).filter((x): x is string => !!x);
    if (tagNames.length > tagIds.length) warnings.push(`${tagNames.length - tagIds.length} unknown tag(s) ignored`);
    const refreshCol = get('refresh').toLowerCase();
    const explicitRefresh = ['yes', 'y', 'true', '1', 'refresh'].includes(refreshCol) || tagIds.includes('tag-refresh');
    const refreshHint = !explicitRefresh && /refresh/i.test(notesText);

    const sameBnp = bpNumber ? existing.filter((p) => p.bpNumber.toLowerCase() === bpNumber.toLowerCase()) : [];
    // Same B&P *and* same kickoff date = duplicate. A repeated B&P alone may be a refresh.
    const dup = kickoff ? sameBnp.find((p) => p.kickoffDate === kickoff) ?? null : null;
    if (dup) warnings.push('Matches an existing record (same B&P and kickoff) — skipped by default');
    else if (sameBnp.length) warnings.push(`B&P already exists (${sameBnp.length} record${sameBnp.length > 1 ? 's' : ''}) — imported as a separate record`);
    const fileKey = `${bpNumber.toLowerCase()}|${kickoff}`;
    let inFileDup = false;
    if (bpNumber && kickoff && seenInFile.has(fileKey)) {
      inFileDup = true;
      warnings.push(`Same B&P and kickoff as file row ${seenInFile.get(fileKey)} — skipped by default`);
    } else if (bpNumber && kickoff) seenInFile.set(fileKey, i + 2);
    if (refreshHint) warnings.push('Notes mention “refresh” — confirm whether this is a refresh');

    const isCompleted = !!completed;
    const id = opts.makeId();
    const proposal: Proposal = {
      id,
      bpNumber,
      category: cat?.id ?? opts.defaultCategory,
      assigneeId: emp?.id ?? '',
      order: 0,
      status: isCompleted ? 'completed' : 'active',
      kickoffDate: kickoff,
      planningStartDate: cat?.usesPlanningStart ? planning : null,
      dueDate: due,
      completedDate: completed,
      collaboratorIds: [],
      rounds: [],
      checklist: [],
      completedBy: isCompleted ? emp?.id ?? null : null,
      partNumber: get('part'),
      tagIds,
      isRefresh: explicitRefresh,
      originalId: null,
      complexity,
      complexitySnapshot: null,
      firstPass: { status: 'accurate' },
      deliveryException: null,
      notes: notesText ? [{ id: `${id}-n1`, at: opts.now, author: opts.actor, text: notesText, pinned: false }] : [],
      activity: [{ id: `${id}-a1`, at: opts.now, actor: opts.actor, type: 'imported', summary: `Imported from spreadsheet (row ${i + 2})` }],
      createdAt: opts.now,
      updatedAt: opts.now,
      source: 'import',
    };
    if (isCompleted && cat) proposal.complexitySnapshot = snapshotFrom(computeComplexity(complexity, opts.config, cat), opts.now);
    if (explicitRefresh) {
      const orig = sameBnp.filter((p) => p.status === 'completed').sort((a, b) => (b.completedDate ?? '').localeCompare(a.completedDate ?? ''))[0];
      proposal.originalId = orig?.id ?? null;
    }
    out.push({ rowNumber: i + 2, proposal, errors, warnings, duplicateOf: dup?.id ?? null, sameBnp: sameBnp.length, refreshHint, include: errors.length === 0 && !dup && !inFileDup });
  });
  return out;
}
