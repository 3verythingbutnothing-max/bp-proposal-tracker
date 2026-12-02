import { useMemo } from 'react';
import type { Category, CategoryId, Employee, Tag } from '../domain/types';
import { useActiveConfig, useData } from './store';

/** Shared lookups so every page resolves employees, categories, tags and colours identically. */
export function useLookups() {
  const employees = useData((d) => d.employees);
  const categories = useData((d) => d.categories);
  const tags = useData((d) => d.tags);
  const config = useActiveConfig();
  return useMemo(() => {
    const empSorted = [...employees].sort((a, b) => a.order - b.order);
    const catSorted = [...categories].sort((a, b) => a.order - b.order);
    const tagSorted = [...tags].sort((a, b) => a.order - b.order);
    return {
      employees: empSorted,
      activeEmployees: empSorted.filter((e) => e.active),
      empById: new Map<string, Employee>(empSorted.map((e) => [e.id, e])),
      categories: catSorted,
      catById: new Map<CategoryId, Category>(catSorted.map((c) => [c.id, c])),
      tags: tagSorted,
      activeTags: tagSorted.filter((t) => !t.archived),
      tagById: new Map<string, Tag>(tagSorted.map((t) => [t.id, t])),
      config,
      tierColor: (code: string) => config.tiers.find((t) => t.code === code)?.color ?? '#999',
    };
  }, [employees, categories, tags, config]);
}

export type Lookups = ReturnType<typeof useLookups>;
