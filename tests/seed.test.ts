import { describe, expect, it } from 'vitest';
import { generateSeed } from '../src/data/seed';
import { buildRows, completedIn, countBy, summarize } from '../src/domain/analytics';
import { computeComplexity } from '../src/domain/scoring';
import { DEFAULT_CATEGORIES } from '../src/domain/defaults';

const anchor = '2026-12-02';
const data = generateSeed(anchor);
const config = data.scoringVersions[0];
const ctx = { config, categories: data.categories, employees: data.employees, settings: data.settings, today: anchor };
const rows = buildRows(data.proposals, ctx);
const ALL = { start: '2000-01-01', end: '2999-12-31', employeeIds: [], categoryIds: [], tiers: [], refresh: 'all' as const };

describe('synthetic dataset', () => {
  it('is deterministic for the same seed and anchor', () => {
    expect(JSON.stringify(generateSeed(anchor))).toBe(JSON.stringify(data));
  });

  it('has 250–400 records across at least 12 months', () => {
    expect(data.proposals.length).toBeGreaterThanOrEqual(250);
    expect(data.proposals.length).toBeLessThanOrEqual(400);
    const months = new Set(data.proposals.map((p) => p.kickoffDate!.slice(0, 7)));
    expect(months.size).toBeGreaterThanOrEqual(12);
  });

  it('is internally consistent', () => {
    const ids = new Set(data.proposals.map((p) => p.id));
    expect(ids.size).toBe(data.proposals.length);
    expect(new Set(data.proposals.map((p) => p.bpNumber)).size).toBe(data.proposals.length);
    expect(data.tasks.length).toBeGreaterThan(3);
    for (const p of data.proposals) {
      if (p.status === 'completed') {
        expect(p.completedDate).toBeTruthy();
        expect(p.completedDate! >= p.kickoffDate!).toBe(true);
        expect(p.completedDate! < anchor).toBe(true);
        expect(p.completedBy).toBe(p.assigneeId);
      } else {
        expect(p.completedDate).toBeNull();
        expect(p.completedBy).toBeNull();
      }
      if (p.isRefresh) {
        // Refreshes live on the original record: earlier rounds were completed before this one began.
        expect(p.rounds.length).toBeGreaterThan(0);
        const last = p.rounds[p.rounds.length - 1];
        expect(last.completedDate! < p.kickoffDate!).toBe(true);
        expect(p.tagIds).toContain('tag-refresh');
      } else {
        expect(p.rounds).toHaveLength(0);
        expect(p.tagIds).not.toContain('tag-refresh');
      }
      expect(p.collaboratorIds).not.toContain(p.assigneeId);
      // B&P numbers no longer repeat: one card per proposal.
      if (p.deliveryException) {
        expect(p.deliveryException.reason.length).toBeGreaterThan(0);
        expect(p.completedDate! > p.dueDate!).toBe(true);
      }
      if (p.planningStartDate) expect(p.category).toBe('repairs');
    }
  });

  it('stores complexity snapshots that agree with their inputs', () => {
    for (const p of data.proposals.filter((x) => x.complexitySnapshot)) {
      const cat = data.categories.find((c) => c.id === p.category)!;
      const r = computeComplexity(p.complexity, config, cat);
      expect(r.final).toBeCloseTo(p.complexitySnapshot!.final, 6);
      expect(r.tier?.code).toBe(p.complexitySnapshot!.tier);
    }
  });

  it('covers every scenario the demonstration needs', () => {
    const done = completedIn(rows, ALL);
    const s = summarize(done);
    const active = rows.filter((r) => r.p.status === 'active');
    expect(active.length).toBeGreaterThan(10);
    expect(active.some((r) => r.overdue)).toBe(true);
    expect(active.some((r) => !r.complexity.complete)).toBe(true);
    expect(s.onTime.late).toBeGreaterThan(0);
    expect(s.onTime.viaException).toBeGreaterThan(0);
    expect(s.firstPass.corrections).toBeGreaterThan(0);
    expect(s.refreshes).toBeGreaterThan(5);
    expect(s.shared).toBeGreaterThan(5);
    expect(s.complexity.incomplete).toBeGreaterThan(0);
    expect(s.lead.missing).toBeGreaterThan(0); // repairs without a planning start date
    for (const t of ['C1', 'C2', 'C3', 'C4', 'C5'] as const) expect(s.complexity.byTier[t]).toBeGreaterThan(0);
    // Employee and category counts reconcile to total completed.
    const byEmp = countBy(done, (r) => r.ownerId, data.employees.map((e) => e.id));
    const byCat = countBy(done, (r) => r.p.category, DEFAULT_CATEGORIES.map((c) => c.id));
    expect(Object.values(byEmp).reduce((a, b) => a + b, 0)).toBe(s.completed);
    expect(Object.values(byCat).reduce((a, b) => a + b, 0)).toBe(s.completed);
    // Performance is realistic, not uniform.
    expect(s.onTime.rate!).toBeGreaterThan(0.7);
    expect(s.onTime.rate!).toBeLessThan(0.98);
    expect(s.firstPass.rate!).toBeGreaterThan(0.85);
    expect(s.firstPass.rate!).toBeLessThan(0.99);
  });
});
