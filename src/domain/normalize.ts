import { DEFAULT_SETTINGS } from './defaults';
import type { AppData, Proposal, Settings } from './types';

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

export function normalizeData(data: AppData): AppData {
  return { ...data, tasks: data.tasks ?? [], agreements: data.agreements ?? [], settings: normalizeSettings(data.settings), proposals: data.proposals.map(normalizeProposal) };
}
