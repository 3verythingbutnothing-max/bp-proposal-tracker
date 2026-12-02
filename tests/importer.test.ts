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
