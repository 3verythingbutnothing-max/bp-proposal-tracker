import { DEFAULT_SETTINGS } from './defaults';
import type { Agreement, AppData, LtaPerson, Proposal, Settings } from './types';

/**
 * Fill fields added in later versions so older saved, shared or imported data still loads.
 *
 * Each function returns the same object when nothing is missing. The live-sync layer relies on
 * that: it detects unsent local edits by object identity, so incoming data is normalized once,
 * at the sync boundary, before it is recorded as agreed with the server.
 */

export function normalizeProposal(p: Proposal): Proposal {
  return p.rounds && p.checklist && p.collaboratorIds ? p : { ...p, rounds: p.rounds ?? [], checklist: p.checklist ?? [], collaboratorIds: p.collaboratorIds ?? [] };
}

export function normalizeSettings(s: Settings): Settings {
  if (s && Array.isArray(s.customColumns) && Array.isArray(s.updateNotes) && typeof s.ltaGoal === 'number' && typeof s.ltaExpiringDays === 'number') return s;
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    customColumns: s?.customColumns ?? [],
    updateNotes: s?.updateNotes ?? DEFAULT_SETTINGS.updateNotes,
    ltaGoal: typeof s?.ltaGoal === 'number' ? s.ltaGoal : DEFAULT_SETTINGS.ltaGoal,
    ltaExpiringDays: typeof s?.ltaExpiringDays === 'number' ? s.ltaExpiringDays : DEFAULT_SETTINGS.ltaExpiringDays,
  };
}

/** The first sample LTAs listed people from other departments; they are all Supply Chain Project Managers now. */
const RENAMED_SAMPLE_PEOPLE: Record<string, string> = {
  'Morgan R. (Supply Chain)': 'Morgan R.',
  'Priya S. (Program Office)': 'Priya S.',
  'Dana K. (Quality)': 'Dana K.',
};

export function normalizeAgreement(a: Agreement): Agreement {
  const old = (p: LtaPerson) => !p.employeeId && p.name in RENAMED_SAMPLE_PEOPLE;
  if (!old(a.owner) && !a.collaborators.some(old)) return a;
  const fix = (p: LtaPerson) => (old(p) ? { ...p, name: RENAMED_SAMPLE_PEOPLE[p.name] } : p);
  return { ...a, owner: fix(a.owner), collaborators: a.collaborators.map(fix), createdBy: RENAMED_SAMPLE_PEOPLE[a.createdBy] ?? a.createdBy };
}

export function normalizeData(data: AppData): AppData {
  return { ...data, tasks: data.tasks ?? [], agreements: (data.agreements ?? []).map(normalizeAgreement), settings: normalizeSettings(data.settings), proposals: data.proposals.map(normalizeProposal) };
}
