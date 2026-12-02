# Architecture

## Overview

```
 ┌──────────────── UI (React, src/pages, src/ui) ────────────────┐
 │ Overview · Action Item Board · Proposal Tracker · Analytics · Config │
 └───────────────┬───────────────────────────────┬────────────────┘
                 │ actions (create, move, complete, score…)
                 ▼                               │ reads
 ┌──────────── Store (src/state/store.ts) ───────┴───────┐
 │ single in-memory AppData · undo stack · activity log   │
 │ derived Rows (memoised) ──► Analytics layer            │
 └───────────────┬────────────────────────────────────────┘
                 │ DataRepository interface (src/data/repository.ts)
     ┌───────────┴───────────┐
     ▼                       ▼
 IndexedDbRepository     (Phase Two) RemoteRepository → approved API → SQL
 (this browser only)
```

- **One source of truth.** `AppData` holds employees, categories, tags, proposals, scoring versions and settings. The board, tracker, drawer, Overview and Analytics all read from it and write through store actions. No page keeps its own copy.
- **Pure domain layer** (`src/domain/`): no React and no storage. `scoring.ts` holds the complexity engine and config validation, `analytics.ts` every KPI, `dates.ts` calendar and business-day maths, `importer.ts` and `csv.ts` spreadsheet I/O. Unit tests cover all of them.
- **Derived rows.** `buildRows()` turns each proposal into a `Row` holding its owner of record, complexity (snapshot or live), lead time with any missing-data reason, raw and adjusted on-time status, and overdue state. It is memoised on the inputs that affect it, so every chart reconciles to the same numbers.

## Data model (`src/domain/types.ts`)

| Entity | Implementation |
|---|---|
| Employees | `Employee` (`id`, names, initials, colour, `active`, bucket `order`) |
| Proposal categories | `Category` (colour, Range BOM applicability, Planning Start field, lead-time baseline, applicable criteria) |
| Tags / proposal tags | `Tag`; many-to-many via `Proposal.tagIds` |
| Proposals | `Proposal`. The stable `id` is the key; `bpNumber` may repeat |
| Notes | `Proposal.notes[]` (timestamp, simulated author, pinned, edited) |
| Activity | `Proposal.activity[]`, appended automatically on every significant change |
| Complexity criteria / definitions | `ComplexityConfig.criteria[]` (weights, five definitions, numeric thresholds, provisional flags) |
| Complexity assessments | `Proposal.complexity` (inputs: counts, 1–5 scores, Range BOMs) |
| Complexity configuration versions | `AppData.scoringVersions[]`; the highest version is active |
| Finalised assessments | `Proposal.complexitySnapshot` (frozen at completion, with `configVersion`) |
| Delivery exceptions | `Proposal.deliveryException` (reason, recorded at and by, notes) |
| Refresh relationships | `Proposal.isRefresh` + `Proposal.originalId` |
| Application settings | `Settings` |

In a relational backend these become separate tables (`proposal_tags`, `proposal_notes`, `proposal_activity`, `complexity_assessments`, `delivery_exceptions`) with the same fields.

## Key rules encoded in code

- **Historical scoring integrity:** completing a proposal stores a snapshot under the active configuration version. Analytics use the snapshot, so later configuration changes do not silently rewrite history. Recalculation is explicit, either per proposal or in bulk from Configuration, and every recalculation is logged.
- **Attribution:** completed work is credited to `completedBy`, the owner at completion. Later reassignment does not move historical credit.
- **Missing is not zero:** unscored criteria make an assessment incomplete; a missing baseline excludes a lead time; a missing due date excludes a proposal from on-time delivery. Empty periods return `null` and display as "—" or No data.
- **Refresh sync:** the Refresh tag and the `isRefresh` flag are reconciled on every write (`syncRefresh`).

## Persistence

`DataRepository` defines `load()`, `save(data, changedCollections)` and `clear()`. The store debounces writes for 250 ms and saves only the collections that changed.

- `IndexedDbRepository` stores one object store per collection plus a key/value store for settings and meta.
- `MemoryRepository` is the fallback when IndexedDB is unavailable (some private-browsing modes), and is used by the tests.

**This is browser-local persistence.** Each browser profile has its own copy, nothing is shared, and clearing site data removes it.

## Phase Two: shared multi-user application

Recommended path, in order of preference:

1. **Extend an approved existing system.** If the Proposal Workbench (PostgreSQL) becomes the system of record, add the fields listed in [AUDIT.md](AUDIT.md) §4 and expose `/api/proposals`, `/api/config` and `/api/analytics`. Implement `RemoteRepository` against them, and replace the full-collection `save()` with per-record PATCH calls carrying a `version` column for optimistic concurrency.
2. **Microsoft stack.** If corporate IT prefers Microsoft, use Dataverse or SQL Server behind an Azure Function or App Service API with Microsoft Entra ID sign-in (MSAL in the SPA, On-Behalf-Of to the API). SharePoint Lists are viable for a small team but weak for analytics joins and versioned scoring.
3. **Server responsibilities:** validate with the same rules as `validateScoringConfig` and the importer (share `src/domain` as a package), keep a central audit log, enforce role-based permissions (for example, only managers activate scoring versions or record exceptions), take backups, and run analytics queries server-side for large histories.

None of this has been provisioned. It needs corporate IT, security and data-governance approval before any real proposal data is entered.

## Front end

- React 19 + TypeScript (strict) + Vite. There is no UI or chart library: charts are hand-built SVG components (`src/ui/charts.tsx`) using the employee, category, tier and outcome palettes, which were checked for colour-vision-deficiency separation.
- Hash routing (`#/board`, `#/tracker/repairs`, `#/analytics?view=individual`) makes refreshes and deep links work on GitHub Pages without a 404 fallback.
- Design tokens live in `src/styles/tokens.css`, and all motion durations come from tokens. `prefers-reduced-motion` disables animation.
- Fonts (Inter, Barlow Semi Condensed, IBM Plex Mono) are bundled from npm, so the app makes no third-party requests at runtime.
