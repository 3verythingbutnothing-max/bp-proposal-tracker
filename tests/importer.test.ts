import { describe, expect, it } from 'vitest';
import { parseCSV, toCSV } from '../src/domain/csv';
import { autoMap, buildCandidates, parseDate } from '../src/domain/importer';
import { DEFAULT_CATEGORIES, DEFAULT_EMPLOYEES, DEFAULT_TAGS, defaultScoringConfig } from '../src/domain/defaults';
import { emptyComplexity } from '../src/domain/scoring';
import type { Proposal } from '../src/domain/types';

let seq = 0;
const base = {
  employees: DEFAULT_EMPLOYEES,
  categories: DEFAULT_CATEGORIES,
  tags: DEFAULT_TAGS,
  config: defaultScoringConfig('2026-01-01T00:00:00Z'),
  actor: 'Tester',
  makeId: () => `imp-${++seq}`,
  now: '2026-12-01T00:00:00Z',
};

const existing = [
  { id: 'e1', bpNumber: 'B&P-26-0100', kickoffDate: '2026-03-02', status: 'completed', completedDate: '2026-03-20', complexity: emptyComplexity() } as unknown as Proposal,
];

describe('CSV', () => {
  it('round-trips quotes, commas and newlines and strips the BOM', () => {
    const csv = toCSV([['a', 'b'], ['x, "y"', 'line1\nline2']]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(parseCSV(csv)).toEqual([['a', 'b'], ['x, "y"', 'line1\nline2']]);
  });
  it('neutralises formula injection in exported text', () => {
    expect(toCSV([['=HYPERLINK("x")']])).toContain(`'=HYPERLINK`);
  });
  it('detects tab-separated files', () => {
    expect(parseCSV('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('import', () => {
  it('maps tracker column names automatically', () => {
    expect(autoMap(['B&P Number', 'Assigned To', 'Kickoff Date', 'Weighted Complexity Score', 'Range BOMs'])).toEqual(['bpNumber', 'assignee', 'kickoff', 'ignore', 'rangeBoms']);
  });
  it('parses common spreadsheet date formats', () => {
    expect(parseDate('2026-11-03')).toBe('2026-11-03');
    expect(parseDate('11/3/2026')).toBe('2026-11-03');
    expect(parseDate('11/3/26')).toBe('2026-11-03');
    expect(parseDate('46329')).toBe('2026-11-03');
    expect(parseDate('13/45/2026')).toBe('invalid');
    expect(parseDate('')).toBeNull();
  });
  it('validates rows, flags duplicates and refresh hints without overwriting existing records', () => {
    const rows = [
      ['B&P-26-0100', 'Emily', '3/2/2026', '3/15/2026', '3/14/2026', '3', '2', '1', '2', '1', '', 'First pass'], // duplicate of e1
      ['B&P-26-0100', 'Giselle', '6/1/2026', '6/12/2026', '', '', '', '', '', '', '', 'Refresh requested'], // repeated B&P → refresh hint
      ['', 'Jay', '6/1/2026', '', '', '', '', '', '', '', '', ''], // missing B&P
      ['B&P-26-0200', 'Nobody', '6/1/2026', '', '', '', '', '', '', '', '', ''], // unknown employee
      ['B&P-26-0300', 'Jay', '6/10/2026', '6/5/2026', '6/1/2026', '7', '', '', '', '', '', ''], // completion before kickoff + bad score
    ];
    const header = ['B&P Number', 'Assigned To', 'Kickoff Date', 'Due Date', 'Date Completed', 'Line Item Score', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Range BOMs', 'Notes'];
    const c = buildCandidates({ ...base, rows, mapping: autoMap(header), defaultCategory: 'spares', existing });
    expect(c[0].duplicateOf).toBe('e1');
    expect(c[0].include).toBe(false);
    expect(c[0].proposal.status).toBe('completed');
    expect(c[1].duplicateOf).toBeNull();
    expect(c[1].sameBnp).toBe(1);
    expect(c[1].refreshHint).toBe(true);
    expect(c[1].proposal.isRefresh).toBe(false); // requires confirmation
    expect(c[1].include).toBe(true);
    expect(c[2].errors).toContain('Missing B&P number');
    expect(c[3].errors.some((e) => e.includes('Unknown employee'))).toBe(true);
    expect(c[4].errors).toContain('Completion date is before kickoff');
    expect(c[4].warnings.some((w) => w.includes('not 1–5'))).toBe(true);
    expect(c[4].proposal.complexity.scores.lineItems).toBeNull();
  });
});

describe('older-year sheets', () => {
  const oldSheet = [
    ['FY2024 Spares B&P log'],
    [],
    ['BNP #', 'Analyst', 'Date Due', 'Completed On', 'Customer'],
    ['B&P-24-0001', 'Emily', '3/15/2024', 'Mar 14, 2024', 'Navy'],
    ['B&P-24-0002', 'Pat Former', '04/01/2024', '2024/04/03', 'Army'],
    ['BNP #', 'Analyst', 'Date Due', 'Completed On', 'Customer'],
    ['', '', '', '', ''],
    ['B&P-24-0003', 'Jay', '5/1/2024', '', 'Navy'],
  ];

  it('finds the title row under a heading and matches differently named columns', async () => {
    const { detectHeaderRow, dataRows } = await import('../src/domain/importer');
    const h = detectHeaderRow(oldSheet);
    expect(h).toBe(2);
    expect(dataRows(oldSheet, h)).toHaveLength(3); // blank row and repeated header dropped
    expect(autoMap(oldSheet[h])).toEqual(['bpNumber', 'assignee', 'due', 'completed', 'ignore']);
    expect(autoMap(['Date Completed (MM/DD)', 'B&P No.', 'First Pass'])).toEqual(['completed', 'bpNumber', 'firstPass']);
  });

  it('marks data the sheet never had as not tracked instead of blank or default', async () => {
    const { dataRows, unknownNames } = await import('../src/domain/importer');
    const rows = dataRows(oldSheet, 2);
    const mapping = autoMap(oldSheet[2]);
    expect(unknownNames(rows, mapping, DEFAULT_EMPLOYEES)).toEqual(['Pat Former']);
    const former = { id: 'emp-former', fullName: 'Pat Former', displayName: 'Pat', initials: 'PF', color: '#333', active: false, order: 9 };
    const col = { id: 'col-cust', name: 'Customer', type: 'select' as const, options: ['Navy', 'Army'], categories: [], createdAt: '' };
    const c = buildCandidates({
      ...base,
      employees: [...DEFAULT_EMPLOYEES, former],
      rows,
      mapping: [...mapping.slice(0, 4), 'custom:col-cust'],
      customColumns: [col],
      nameMap: { 'pat former': 'emp-former' },
      defaultCategory: 'spares',
      existing: [],
    });
    expect(c.every((x) => x.errors.length === 0)).toBe(true);
    const [a, b, active] = c.map((x) => x.proposal);
    expect(a.completedDate).toBe('2024-03-14');
    expect(b.completedDate).toBe('2024-04-03');
    expect(b.assigneeId).toBe('emp-former');
    expect(a.untracked).toEqual(['complexity', 'rangeBoms', 'firstPass']);
    expect(a.complexitySnapshot).toBeNull();
    expect(a.custom).toEqual({ 'col-cust': 'Navy' });
    // Active work stays tracked: it should still get scored.
    expect(active.status).toBe('active');
    expect(active.untracked).toEqual([]);
    // No warnings for columns the sheet simply doesn't have.
    expect(c[0].warnings).toEqual([]);
  });

  it('skips rows for names set to skip', () => {
    const c = buildCandidates({ ...base, rows: [['B&P-1', 'Nobody', '2024-01-02']], mapping: ['bpNumber', 'assignee', 'completed'], nameMap: { nobody: 'skip' }, defaultCategory: 'spares', existing: [] });
    expect(c[0].include).toBe(false);
    expect(c[0].errors).toEqual([]);
  });

  it('reads first-pass values and guesses new column types', async () => {
    const { inferColumnType } = await import('../src/domain/importer');
    const c = buildCandidates({ ...base, rows: [['B&P-1', 'Emily', '2024-01-02', 'Yes'], ['B&P-2', 'Emily', '2024-01-03', 'Corrections']], mapping: ['bpNumber', 'assignee', 'completed', 'firstPass'], defaultCategory: 'spares', existing: [] });
    expect(c.map((x) => x.proposal.firstPass.status)).toEqual(['accurate', 'corrections']);
    expect(c[0].proposal.untracked).not.toContain('firstPass');
    expect(inferColumnType(['1/2/2024', '2024-03-04'])).toBe('date');
    expect(inferColumnType(['$1,200', '35'])).toBe('number');
    expect(inferColumnType(['Y', 'n', 'x'])).toBe('checkbox');
    expect(inferColumnType(['Navy', 'Army', 'Navy', 'Army'])).toBe('select');
    expect(parseDate('5-Mar-24')).toBe('2024-03-05');
  });
});
