import { isValidISO } from '../domain/dates';
import { termEndMonths } from '../domain/lta';
import type { Agreement, AltSource, Employee, ISODate, LtaPerson } from '../domain/types';

/**
 * Sample long-term agreements, generated relative to the anchor date. Every supplier, part number,
 * person outside the team and file location is fictional. Ids are fixed so two browsers adding the
 * samples at the same moment produce the same records instead of duplicates.
 */

const SUPPLIERS = [
  'Larkspur Precision Machining', 'Quillon Cable Works', 'Fenwick Castings', 'Brightwater Electronics', 'Halden Fastener Supply',
  'Corvane Plastics', 'Merrow Thermal Systems', 'Ashgrove Optics', 'Penrith Gear & Drive', 'Tallis Circuit Assembly',
  'Wexford Seals & Gaskets', 'Ridgeline Metal Finishing', 'Osprey Connector Co.', 'Kestrel Wire Harness', 'Marlow Bearing Supply',
];
const OTHERS: LtaPerson[] = [
  { employeeId: null, name: 'Morgan R.' },
  { employeeId: null, name: 'Priya S.' },
  { employeeId: null, name: 'Dana K.' },
  { employeeId: null, name: 'Riley T.', role: 'buyer' },
  { employeeId: null, name: 'Casey W.', role: 'buyer' },
];
const NOTES = [
  'Pricing held for the full term; annual review in Q1.',
  'Covers spares and repair quantities. Minimum order quantity applies.',
  'Renewal of the previous agreement with updated part list.',
  'Lead time commitment of 12 weeks from order.',
  'Price breaks at 50 and 100 units.',
  '',
];

/** [year offset, month, day, supplier, owner, collaborators, term in years or null, term in months]. Owners 0–2 are teammates, 3–5 Supply Chain PMs, 6+ buyers (their LTAs don't count toward the goal). A term in months makes a shorter price agreement. */
type Row = [number, number, number, number, number, number[], number | null, number?];
const ROWS: Row[] = [
  // Three years back: mostly expired by now.
  [-3, 2, 14, 0, 0, [], 2], [-3, 5, 2, 2, 1, [3], 3], [-3, 8, 21, 4, 2, [], 2], [-3, 11, 9, 7, 3, [0], 3],
  [-3, 4, 18, 10, 1, [], 1], [-3, 9, 27, 13, 0, [1], null],
  // Two years back: some ending soon.
  [-2, 1, 8, 1, 1, [], 2], [-2, 1, 27, 3, 2, [0], 2], [-2, 2, 19, 5, 0, [], 2], [-2, 3, 11, 6, 4, [2], 3],
  [-2, 4, 30, 8, 1, [], 3], [-2, 6, 16, 9, 2, [], null], [-2, 7, 22, 11, 0, [4], 3], [-2, 9, 5, 12, 1, [], 2],
  [-2, 10, 28, 14, 2, [1], 5],
  // Last year.
  [-1, 1, 13, 0, 0, [], 3], [-1, 1, 29, 2, 1, [5], 2], [-1, 2, 20, 4, 2, [], 3], [-1, 3, 6, 5, 0, [1], 2],
  [-1, 3, 25, 7, 1, [], null], [-1, 4, 15, 8, 3, [2], 3], [-1, 5, 7, 10, 2, [], 2], [-1, 6, 3, 11, 0, [], 3],
  [-1, 6, 24, 13, 1, [0], 5], [-1, 7, 30, 14, 2, [], 3], [-1, 9, 9, 3, 0, [5], 2], [-1, 10, 14, 6, 1, [], 3],
  [-1, 11, 4, 9, 4, [1], 2], [-1, 12, 10, 12, 2, [], null],
  // This year.
  [0, 1, 21, 1, 1, [], 3], [0, 2, 10, 3, 0, [2], 2], [0, 3, 4, 5, 2, [], 3], [0, 3, 30, 8, 1, [3], 5],
  [0, 4, 22, 10, 0, [], 3], [0, 5, 19, 12, 2, [0], null], [0, 6, 11, 14, 5, [1], 2], [0, 7, 15, 0, 1, [], 3],
  [0, 8, 26, 2, 0, [1, 2], 3], [0, 9, 23, 6, 2, [], 2], [0, 10, 20, 9, 1, [4], 3], [0, 12, 3, 11, 0, [], 5],
  // This year, made by buyers. Kept last so earlier sample ids and part numbers don't change.
  [0, 4, 8, 4, 6, [], 2], [0, 10, 6, 13, 7, [0], 3],
  // Shorter price agreements: not LTAs, so they never count toward the goal.
  [-1, 8, 12, 1, 0, [], null, 9], [0, 2, 24, 7, 2, [], null, 6], [0, 6, 2, 12, 1, [0], null, 9], [0, 9, 14, 3, 0, [], null, 6],
];

/** Programs the samples support. Fictional. */
const PROGRAMS = ['Atlas', 'Beacon', 'Cobalt', 'Driftwood', ''];

function partNumbers(i: number): string[] {
  const n = 1 + (i % 3);
  const prefix = ['SYN', 'DMO', 'XPN', 'TST'][i % 4];
  return Array.from({ length: n }, (_, k) => `${prefix}-${String(10000 + ((i * 7919 + k * 104729) % 89999)).padStart(5, '0')}-${String(((i + k) % 98) + 1).padStart(2, '0')}`);
}

export function seedAgreements(anchor: ISODate, employees: Employee[]): Agreement[] {
  const team = [...employees].filter((e) => e.active).sort((a, b) => a.order - b.order);
  const person = (i: number): LtaPerson => {
    const e = team[i];
    return i < 3 && e ? { employeeId: e.id, name: e.displayName } : OTHERS[(i - 3 + OTHERS.length * 3) % OTHERS.length];
  };
  const year = Number(anchor.slice(0, 4));
  const out: Agreement[] = [];
  ROWS.forEach(([dy, m, d, s, o, collabs, term, months], i) => {
    const y = year + dy;
    const signed = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (!isValidISO(signed) || signed > anchor) return;
    const owner = person(o);
    const collaborators = collabs.map(person).filter((c) => c.name !== owner.name);
    const supplier = SUPPLIERS[s];
    const at = `${signed}T15:00:00.000Z`;
    out.push({
      id: `lta-sample-${y}-${String(i + 1).padStart(2, '0')}`,
      supplier,
      partNumbers: partNumbers(i),
      owner,
      collaborators,
      ...(o >= 6 && { countsTowardGoal: false }),
      signedDate: signed,
      expiresDate: months ? termEndMonths(signed, months) : term ? termEndMonths(signed, term * 12) : null,
      ...(PROGRAMS[i % PROGRAMS.length] && { program: PROGRAMS[i % PROGRAMS.length] }),
      fileRef: i % 2 ? `https://example.com/agreements/LTA-${y}-${String(i + 1).padStart(2, '0')}` : `S:\\Supply Chain\\LTAs\\${y}\\${supplier}.pdf`,
      notes: NOTES[i % NOTES.length],
      createdAt: at,
      updatedAt: at,
      createdBy: owner.name,
      source: 'seed',
    });
  });
  return out;
}

/**
 * Sample alternate sources: a few parts from the sample agreements with other suppliers that can
 * supply them. Fictional, with fixed ids.
 */
export function seedSources(anchor: ISODate, employees: Employee[]): AltSource[] {
  const team = [...employees].filter((e) => e.active).sort((a, b) => a.order - b.order);
  const year = Number(anchor.slice(0, 4));
  const rows: [number, number, number, number, number][] = [
    // [sample row, supplier, months ago, person, note]
    [2, 9, 14, 0, 0], [2, 11, 3, 1, 1], [5, 1, 10, 2, 2], [9, 4, 7, 0, 0], [9, 13, 2, 1, 3],
    [16, 6, 5, 2, 1], [21, 0, 4, 0, 2], [21, 14, 1, 1, 0], [30, 8, 6, 2, 3], [33, 10, 0, 0, 1],
  ];
  const notes = ['First article passed.', 'Quoted within 5% of the current source.', '', 'Approved for spares only.'];
  return rows.map(([r, sup, ago, who, note], i) => {
    const total = year * 12 + Number(anchor.slice(5, 7)) - 1 - ago;
    let date = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-${String(3 + ((i * 5) % 24)).padStart(2, '0')}`;
    if (date > anchor) date = anchor;
    const at = `${date}T15:00:00.000Z`;
    return {
      id: `src-sample-${String(i + 1).padStart(2, '0')}`,
      partNumber: partNumbers(r)[0],
      supplier: SUPPLIERS[sup],
      addedDate: date,
      addedBy: team[who]?.displayName ?? 'Sample',
      notes: notes[note],
      createdAt: at,
      updatedAt: at,
      source: 'seed' as const,
    };
  });
}
