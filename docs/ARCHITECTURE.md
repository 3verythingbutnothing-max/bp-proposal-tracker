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
 │ derived Rows (memoized) ──► Analytics layer            │
 └───────────────┬────────────────────────────────────────┘
                 │ DataRepository interface (src/data/repository.ts)
     ┌───────────┴───────────┐
     ▼                       ▼
 IndexedDbRepository     SyncRepository ──HTTP + WebSocket──► Cloudflare Worker
 (browser-only mode,     (live team mode;                    └ Durable Object "team"
  and offline cache)      IndexedDB kept as offline cache)      (one key per record)
```

- **One source of truth.** `AppData` holds employees, categories, tags, proposals, scoring versions and settings. The board, tracker, drawer, Overview and Analytics all read from it and write through store actions. No page keeps its own copy.
- **Pure domain layer** (`src/domain/`): no React and no storage. `scoring.ts` holds the complexity engine and config validation, `analytics.ts` every KPI, `dates.ts` calendar and business-day math, `columns.ts` tracker column layouts, `goals.ts` yearly goals, `importer.ts` and `csv.ts` spreadsheet I/O. Unit tests cover all of them.
- **Derived rows.** `buildRows()` turns each proposal into a `Row` holding its owner of record, complexity (snapshot or live), lead time with any missing-data reason, raw and adjusted on-time status, and overdue state. It is memoized on the inputs that affect it, so every chart reconciles to the same numbers.

## Data model (`src/domain/types.ts`)

| Entity | Implementation |
|---|---|
| Employees | `Employee` (`id`, names, initials, color, `active`, bucket `order`) |
| Proposal types | `Category` (name, color, order, `archived`, column layout, Range BOM applicability, Planning Start field, lead-time baseline, applicable criteria) |
| Tags / proposal tags | `Tag`; many-to-many via `Proposal.tagIds` |
| Proposals | `Proposal`. The stable `id` is the key; `bpNumber` may repeat |
| Notes | `Proposal.notes[]` (timestamp, simulated author, pinned, edited) |
| Activity | `Proposal.activity[]`, appended automatically on every significant change |
| Complexity criteria / definitions | `ComplexityConfig.criteria[]` (weights, five definitions, numeric thresholds, provisional flags) |
| Complexity assessments | `Proposal.complexity` (inputs: counts, 1–5 scores, Range BOMs) |
| Complexity configuration versions | `AppData.scoringVersions[]`; the highest version is active |
| Finalized assessments | `Proposal.complexitySnapshot` (frozen at completion, with `configVersion`) |
| Delivery exceptions | `Proposal.deliveryException` (reason, recorded at and by, notes) |
| Refresh relationships | `Proposal.isRefresh` + `Proposal.originalId` |
| Goals | `Goal` (metric, target, per-year targets, proposal types, individual targets) in `Settings.goals` |
| Application settings | `Settings` |

In a relational backend these become separate tables (`proposal_tags`, `proposal_notes`, `proposal_activity`, `complexity_assessments`, `delivery_exceptions`) with the same fields.

## Key rules encoded in code

- **Historical scoring integrity:** completing a proposal stores a snapshot under the active configuration version. Analytics use the snapshot, so later configuration changes do not silently rewrite history. Recalculation is explicit, either per proposal or in bulk from Configuration, and every recalculation is logged.
- **Attribution:** completed work is credited to `completedBy`, the owner at completion. Later reassignment does not move historical credit.
- **Missing is not zero:** unscored criteria make an assessment incomplete; a missing baseline excludes a lead time; a missing due date excludes a proposal from on-time delivery. Empty periods return `null` and display as "—" or No data.
- **Refresh sync:** the Refresh tag and the `isRefresh` flag are reconciled on every write (`syncRefresh`).

## Refreshes, collaborators and action items

- **Refresh rounds.** A refresh never creates a new record. `addRefresh` archives the finished round (dates, completion, owner, collaborators, part number, first-pass, exception, complexity snapshot) into `Proposal.rounds` and reactivates the same proposal with the new request and due dates. `buildRows` expands each proposal into one row per round (`key` = `id` for the current round, `id~rN` for earlier ones; `historical` marks archived rounds), so analytics count every completed round while the board and tracker show one card per proposal (`currentRows`).
- **Credit.** `Row.creditIds` = owner plus `collaboratorIds`; `Row.shared` when more than one person is credited. Employee filters and per-person metrics use credit; team totals count each row once; `contributionSplit` gives solo-by-owner counts plus one shared bucket (the yellow slice).
- **Miscellaneous action items** live in `AppData.tasks` (`ActionTask`). They share bucket ordering with proposals (`boardItems`, `moveItem`, `renumberBoth`) and support notes, checklists, collaborators and activity, but never enter proposal analytics.

## Persistence

`DataRepository` defines `load()`, `save(data, changedCollections)` and `clear()`. The store debounces writes for 250 ms and saves only the collections that changed.

- `IndexedDbRepository` stores one object store per collection plus a key/value store for settings and meta. It writes only the records that changed, combined with what another tab of the same browser saved to them.
- `MemoryRepository` is the fallback when IndexedDB is unavailable (some private-browsing modes), and is used by the tests.

- `SyncRepository` (when `VITE_SYNC_URL` is set) loads the shared dataset from `GET /api/state`, compares each save record by record with what it last had, and posts only changed records to `/api/ops`. A WebSocket delivers every save in the order the server stored it, our own included. Reset and restore use `/api/replace`, which makes every client download everything again; they report a failure and change nothing when the server can't be reached.
- **People editing at once.** The server keeps only the last version of a record, so a save can overwrite one its author hadn't seen. Each save says which revision it was based on (`b`). Every browser uses that to work out what the save changed and applies only that (`mergeRecord` in `src/domain/merge.ts`), in the same order, so all of them get the same record: different fields are both kept, and for the same field the later save wins. If the result differs from what the server stored, the author of the save sends it, or another browser does a few seconds later.
- **Large saves** are split, because the server answers a save over 512 KB by telling everyone to download again, and earlier versions are kept across such downloads so a late save can still be understood. Nothing is sent while the live connection is down.
- **Frozen scores** are calculated from the inputs stored beside them, so when two people's scoring is combined the result is calculated again (`mergeScored` in `src/domain/scoring.ts`).
- **Offline.** Unsent records are kept in IndexedDB per tab with the version they were based on. They are combined with the server's data on reconnect, or the next time the site is opened in that browser if the tab was closed. Web Locks tell which tabs are still open.
- **Undo and open forms** use the same merge: `revertChange` takes back only values still as that change left them, and saving a goal or an LTA sends only what was changed in the form.
- The Worker (`server/src/index.ts`) accepts requests only from the allowed browser origins, validates collections, ids and sizes, stores one Durable Object key per record and broadcasts changes and presence. There is no authentication.

Without a sync server the app is browser-local: each browser profile has its own copy.

## Phase Two: an approved production system

Recommended path, in order of preference:

1. **Extend an approved existing system.** If the Proposal Workbench (PostgreSQL) becomes the system of record, add the fields listed in [AUDIT.md](AUDIT.md) §4 and expose the same small API the demo's sync server has (state, record ops, live channel). `SyncRepository` already sends per-record changes; add a `version` column for optimistic concurrency and sign-in in front of it.
2. **Microsoft stack.** If corporate IT prefers Microsoft, use Dataverse or SQL Server behind an Azure Function or App Service API with Microsoft Entra ID sign-in (MSAL in the SPA, On-Behalf-Of to the API). SharePoint Lists are viable for a small team but weak for analytics joins and versioned scoring.
3. **Server responsibilities:** validate with the same rules as `validateScoringConfig` and the importer (share `src/domain` as a package), keep a central audit log, enforce role-based permissions (for example, only managers activate scoring versions or record exceptions), take backups, and run analytics queries server-side for large histories.

None of this has been provisioned. It needs corporate IT, security and data-governance approval before any real proposal data is entered.

## Columns, proposal types and goals

These three are data, not code, so they can be changed in the app and are shared like any other record.

- **Columns** (`src/domain/columns.ts`). Each tracker has a list of `ColumnSpec`s (`proposalColumns(category)` or `LTA_COLUMNS`, plus custom columns) and an optional saved `ColumnLayout` of order, hidden columns, extras shown and renamed headings. `resolveColumns` combines the two, so a column added later in code appears in its usual place in layouts saved earlier. Proposal layouts are stored on the `Category`, the LTA layout in `settings.ltaColumns`. The heading row, its menu, the Columns button and the Configuration page all use `src/ui/trackerColumns.tsx`. To add a built-in column: add it to `proposalColumns`, its width, alignment and sort value to `src/pages/tracker/columnView.ts`, and its cell and CSV value to `src/pages/tracker/cells.tsx` (for LTAs, `LTA_COLUMNS` and `src/pages/ltas/columns.tsx`).
- **Proposal types.** A type is a `Category` record with any id; nothing in the app lists the types by name. A type with proposals, or one a goal is limited to, can be archived but not removed: its proposals stay in analytics, and its tab stays while it has active work. If one person removes a type while another is adding a proposal to it, the type is put back.
- **Goals** (`src/domain/goals.ts`). A year without its own target carries on from the latest earlier one, and editing a past year does not change the years after it. Goals are for the team; `individual` adds per-person targets (an even share for counts, the team target for averages, unless set). To add something to measure: add it to `GoalMetric`, `GOAL_METRICS` and `measure`. The LTA goal has a fixed id (`goal-ltas`) and its number is also written to `settings.ltaGoal` for browsers still on an older version.

## Performance

Tracker and LTA rows are memoized components, and `store.rows()` caches the derived row of each proposal, so editing one record recalculates and redraws that row only. Column layouts, goals and names are not inputs to a derived row, so changing them recalculates nothing. Resizing a column changes a width without rendering the rows again.

## Front end

- React 19 + TypeScript (strict) + Vite. There is no UI or chart library: charts are hand-built SVG components (`src/ui/charts.tsx`) using the employee, category, tier and outcome palettes, which were checked for color-vision-deficiency separation.
- Hash routing (`#/board`, `#/tracker/repairs`, `#/analytics?view=individual`) makes refreshes and deep links work on GitHub Pages without a 404 fallback.
- Design tokens live in `src/styles/tokens.css`, and all motion durations come from tokens. `prefers-reduced-motion` disables animation.
- `src/ui/ErrorBoundary.tsx` wraps the page and the dialogs, so one damaged record can't blank the whole app. It tries again when the data changes.
- Tooltips are one layer (`src/ui/Tooltip.tsx`) drawn above everything else: add `data-tip` to an element to give it one.
- Fonts (Inter, Barlow Semi Condensed, IBM Plex Mono) are bundled from npm, so the app makes no third-party requests at runtime.

## About page and update notes

`src/pages/About.tsx` shows the sample-data notice, where data is stored, the contact and the update notes. Notes live in `settings.updateNotes`, so they follow the same shared/local rules as other settings; resetting the sample data keeps them. The tracker is intended to be integrated with the IPT Proposal Hub; no connection exists yet.

## Data saved by an older version

`src/domain/normalize.ts` fills in fields added since a workspace was saved. With live sync this must happen where data enters (`src/data/sync.ts`), before a record is remembered as synced. Filling in a field later would make the record look edited here and send it to everyone. Saves from browsers still on an older version carry no `b` and are taken as they are.

## Long-term agreements

`Agreement` records live in their own collection (`agreements`), synced and stored like proposals. An LTA's owner and collaborators are `LtaPerson` values: teammates keep their employee id so renames follow, and everyone else is a name with a `role` (Supply Chain Project Manager when missing, buyer or other; see `roleOf`). A person has one role: saving an LTA with a new role for someone updates their other LTAs. `countsTowardGoal: false` keeps an LTA out of the goal count, pace and running total while it is still listed and watched for expiration; a missing value counts. Status (active, expiring soon, expired) is derived from the dates in `src/domain/lta.ts` and never stored. The yearly goal is in `settings.goals`; the expiring-soon window is `settings.ltaExpiringDays`.

Workspaces saved before LTAs existed get the sample LTAs once (`meta.ltaSamples` records that). Sample ids are fixed, so two browsers adding them at the same moment write the same records instead of duplicates. Only the location of a signed agreement is stored; files are never uploaded.

LTA goals cover a calendar year, whatever period Analytics shows, and credit the owner only, so per-person counts add up to the goal count. LTAs are a team goal. If individual goals are turned on in Configuration, each person's target falls back to an even share of the yearly goal, rounded up, and Analytics gets a switch between the two. Which one it shows is session state (`ltaGoalView` in `src/state/ui.ts`), kept apart from the other Analytics filters so switching redraws only the LTA parts.
