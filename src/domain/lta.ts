import { addDays, diffDays, isValidISO } from './dates';
import type { Agreement, Employee, ISODate, LtaPerson } from './types';

/**
 * Long-term agreement (LTA) rules shared by the LTAs page, Analytics and the store.
 *
 * Status is always derived from the dates, never stored, so it can't go stale:
 *   expired   the end date has passed
 *   expiring  the end date is within the "expiring soon" window (Configuration)
 *   active    everything else, including agreements with no end date
 */

export type LtaStatus = 'active' | 'expiring' | 'expired';

export function ltaStatus(a: Pick<Agreement, 'expiresDate'>, today: ISODate, expiringDays: number): LtaStatus {
  if (!a.expiresDate) return 'active';
  if (a.expiresDate < today) return 'expired';
  return diffDays(today, a.expiresDate) <= expiringDays ? 'expiring' : 'active';
}

export const LTA_STATUS_LABEL: Record<LtaStatus, string> = { active: 'Active', expiring: 'Expiring soon', expired: 'Expired' };

/** Same person whether they were picked from the team or typed. */
export function personKey(p: LtaPerson): string {
  return p.employeeId ? `emp:${p.employeeId}` : `name:${p.name.trim().toLowerCase()}`;
}

/** Current display name: a teammate's latest name, otherwise the typed name. */
export function personName(p: LtaPerson, empById: Map<string, Employee>): string {
  return (p.employeeId && empById.get(p.employeeId)?.displayName) || p.name;
}

/** LTAs are tracked for the team and for Supply Chain Project Managers; nobody else. */
export const SCPM_LABEL = 'Supply Chain Project Manager';
export const SCPM_SHORT = 'Supply Chain PM';

/** Anyone who isn't on the team is a Supply Chain Project Manager. */
export function isScpm(p: LtaPerson): boolean {
  return !p.employeeId;
}

export function fromEmployee(e: Employee): LtaPerson {
  return { employeeId: e.id, name: e.displayName };
}

/** Everyone on an agreement, owner first. */
export function people(a: Agreement): LtaPerson[] {
  return [a.owner, ...a.collaborators];
}

export function involves(a: Agreement, key: string): boolean {
  return people(a).some((p) => personKey(p) === key);
}

export function signedBetween(list: Agreement[], start: ISODate, end: ISODate): Agreement[] {
  return list.filter((a) => a.signedDate >= start && a.signedDate <= end);
}

/** Split "A-1, A-2" or one per line into clean, unique part numbers. */
export function parsePartNumbers(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const v = raw.trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

export function isLink(ref: string): boolean {
  return /^https?:\/\/\S+$/i.test(ref.trim());
}

/**
 * Goal progress for a calendar year: signed so far, and where an even pace would be by `asOf`.
 * Past years use the whole year; future years expect nothing yet.
 */
export function goalProgress(list: Agreement[], year: number, goal: number, today: ISODate) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const signed = signedBetween(list, start, end).length;
  const asOf = today < start ? null : today > end ? end : today;
  const yearDays = diffDays(start, end) + 1;
  const elapsed = asOf ? diffDays(start, asOf) + 1 : 0;
  const pace = goal * (elapsed / yearDays);
  return { signed, goal, pace, remaining: Math.max(0, goal - signed), ahead: signed - pace, complete: asOf === end, pct: goal > 0 ? signed / goal : null };
}

/** Running total of agreements signed by the end of each month (null for months still to come). */
export function cumulativeByMonth(list: Agreement[], year: number, today: ISODate): (number | null)[] {
  const out: (number | null)[] = [];
  let total = 0;
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    if (key > today.slice(0, 7)) {
      out.push(null);
      continue;
    }
    total += list.filter((a) => a.signedDate.startsWith(key)).length;
    out.push(total);
  }
  return out;
}

export interface PersonTally {
  key: string;
  person: LtaPerson;
  owned: number;
  collaborated: number;
}

/** LTAs per person: as owner and as collaborator. Teammates first (team order), then Supply Chain PMs by count. */
export function tallyPeople(list: Agreement[], employees: Employee[]): PersonTally[] {
  const m = new Map<string, PersonTally>();
  const bump = (p: LtaPerson, field: 'owned' | 'collaborated') => {
    const k = personKey(p);
    const t = m.get(k) ?? { key: k, person: p, owned: 0, collaborated: 0 };
    t[field]++;
    m.set(k, t);
  };
  for (const a of list) {
    bump(a.owner, 'owned');
    for (const c of a.collaborators) bump(c, 'collaborated');
  }
  const order = new Map(employees.map((e) => [`emp:${e.id}`, e.order]));
  return [...m.values()].sort((a, b) => {
    const oa = order.get(a.key);
    const ob = order.get(b.key);
    if (oa != null && ob != null) return oa - ob;
    if (oa != null) return -1;
    if (ob != null) return 1;
    return b.owned + b.collaborated - (a.owned + a.collaborated) || a.person.name.localeCompare(b.person.name);
  });
}

export const TERM_PRESETS = [1, 2, 3, 5];

/** End date for a term of whole years from the signed date (the day before the anniversary). */
export function termEnd(signed: ISODate, years: number): ISODate | null {
  if (!isValidISO(signed)) return null;
  const y = Number(signed.slice(0, 4)) + years;
  let anniversary = `${y}${signed.slice(4)}`;
  if (!isValidISO(anniversary)) anniversary = `${y}-03-01`; // Feb 29 → Mar 1 in non-leap years
  return addDays(anniversary, -1);
}
