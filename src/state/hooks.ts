import { ltaGoalOf } from '../domain/goals';
import type { Category, CategoryId, ComplexityConfig, Employee, Goal, Tag } from '../domain/types';
import { useActiveConfig, useData } from './store';

function buildLookups(employees: Employee[], categories: Category[], tags: Tag[], config: ComplexityConfig) {
  const empSorted = [...employees].sort((a, b) => a.order - b.order);
  const catSorted = [...categories].sort((a, b) => a.order - b.order);
  const tagSorted = [...tags].sort((a, b) => a.order - b.order);
  return {
    employees: empSorted,
    activeEmployees: empSorted.filter((e) => e.active),
    empById: new Map<string, Employee>(empSorted.map((e) => [e.id, e])),
    /** Every proposal type, archived ones included (for filters, charts and history). */
    categories: catSorted,
    /** Types offered for new proposals. */
    activeCategories: catSorted.filter((c) => !c.archived),
    catById: new Map<CategoryId, Category>(catSorted.map((c) => [c.id, c])),
    tags: tagSorted,
    activeTags: tagSorted.filter((t) => !t.archived),
    tagById: new Map<string, Tag>(tagSorted.map((t) => [t.id, t])),
    config,
    tierColor: (code: string) => config.tiers.find((t) => t.code === code)?.color ?? '#999',
  };
}

export type Lookups = ReturnType<typeof buildLookups>;

let last: { key: unknown[]; value: Lookups } | null = null;

/**
 * Shared lookups so every page resolves employees, categories, tags and colors identically. One
 * copy is kept for the whole app and rebuilt only when one of its inputs changes.
 */
export function useLookups(): Lookups {
  const employees = useData((d) => d.employees);
  const categories = useData((d) => d.categories);
  const tags = useData((d) => d.tags);
  const config = useActiveConfig();
  const key = [employees, categories, tags, config];
  if (!last || last.key.some((k, i) => k !== key[i])) last = { key, value: buildLookups(employees, categories, tags, config) };
  return last.value;
}

/** The LTA goal. Use `goalTarget(goal, year)` for a year's number. */
export function useLtaGoal(): Goal {
  return useData((d) => ltaGoalOf(d.settings));
}
