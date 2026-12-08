# Existing application audit

Audit date: 2 December 2026. Scope: repositories reachable from the authenticated GitHub account used for this build, plus the local workspace. Both repositories were cloned read-only into a temporary folder; nothing was modified, and no code or data from them was copied into this repository.

## What was found

| Repository | Visibility | What it is (confirmed from its README, schema and source) |
|---|---|---|
| `drs-rfq-hub` ("DRS RFQ Hub", the existing DRS Hub demo) | Private | Next.js 15 + Prisma + SQLite/Cloudflare D1 demo of proposal sourcing: multi-BOM proposals, supplier RFQs, quote intake, negotiation, production planning, role dashboards. All data synthetic. Uses a "fictional concept demonstration" disclaimer and no official DRS logo. |
| `bp-workbench` ("Proposal Workbench", the Proposal Hub candidate) | Public | Next.js 15 + Prisma + PostgreSQL B&P workbench for Analysts and Managers: contracts, proposals, BOMs, suppliers, quotes, RFQ preparation, reviews, notifications, record-derived team metrics. Server-side auth with hashed passwords and sessions. Starts empty, with no seed data. |

No other DRS dashboards, proposal databases or shared design-system packages were reachable. No Excel workbook containing the current B&P complexity formula was available.

## 1. Reusable functionality (confirmed)

- **Visual language (DRS Hub):** a charcoal top bar, white surfaces, a red accent (`#e4002b`), Inter, and dense data tables. The tracker reuses this direction (charcoal chrome, a single red accent, neutral surfaces). No code was reused.
- **Demonstration disclaimer pattern (DRS Hub):** a persistent "fictional concept demonstration" notice and an explicit statement that no official logo is used. The tracker started with the same pattern; since v0.1 the notice is on the About page and in PDF footers instead of a banner.
- **Server-side patterns (both):** Prisma schemas, Zod-validated route handlers, audit-log tables and role checks. These are good references for the Phase Two backend (see ARCHITECTURE.md).

## 2. Overlap (confirmed)

| Concept | DRS Hub | Proposal Workbench | B&P Proposal Tracker |
|---|---|---|---|
| Proposal record with a unique number | `Proposal.proposalNumber` (unique) | `Proposal.number` (unique) | `Proposal.bpNumber` (**not unique**: refreshes repeat it) plus a stable internal `id` |
| Owner / analyst | `bidsProposalAnalystId` | `ownerId` | `assigneeId`, plus `completedBy` frozen at completion |
| Status | 7-value enum | `DRAFT/SOURCING/IN_REVIEW/COMPLETE` | `active/completed` (the board and tracker only need this distinction) |
| Due date | several (`materialQuoteDueDate`, …) | `materialDueDate` | `dueDate` |
| Received date | `dateReceived` | none | `kickoffDate` used as the receipt proxy (see the assumptions in the README) |
| Audit history | `AuditLog` | `AuditEntry` | per-proposal `activity[]` |
| Team metrics | proposal-health scoring | record-derived counts | full analytics layer |

## 3. Missing from both (confirmed)

- A Kanban action-item board with per-employee buckets, drag-and-drop reassignment and completed-task sections
- Proposal categories (Spares / Repairs / Production / Commercial Nuclear) with category-specific columns
- The weighted complexity scoring model (five criteria, Range BOM adjustment, C1–C5 tiers), scoring versions and historical integrity
- On-time delivery with documented exceptions (raw vs adjusted)
- First-pass accuracy tracking
- Refresh designation and refresh-to-original linkage
- Planning Start Date and category-specific lead-time baselines
- Individual and team analytics: category mix, contribution, lead-time min/avg/max, YTD trends
- Configurable employee colours used consistently across charts

## 4. Integration opportunities (recommended, not implemented)

- **Shared proposal identity:** if the Workbench becomes the system of record, its `Proposal` could gain `category`, `isRefresh`, `originalProposalId`, `planningStartDate`, `completedAt`, `completedById` and a related `ComplexityAssessment` table. The tracker's data contract (`src/domain/types.ts`) maps onto that one-to-one.
- **Receipt date:** DRS Hub's `dateReceived` is the authoritative receipt field the brief asks about. If it is adopted, change the demand metrics in `src/domain/analytics.ts` (`incomingIn`) from `kickoffDate` to `receivedDate`. This is a single function.
- **Users and roles:** reuse the Workbench's server-side auth and roles (Analyst/Manager) instead of the tracker's simulated user.
- **Audit:** map `Proposal.activity[]` onto the existing `AuditEntry` table.

## 5. Existing architecture and infrastructure (confirmed)

- DRS Hub: Next.js on Cloudflare Workers (OpenNext) with a Cloudflare D1 database.
- Workbench: self-hosted Next.js + PostgreSQL 16; no deployment identifiers committed.
- Neither repository uses GitHub Pages. Neither exposes an API that this static demo could call without CORS changes, authentication and approval.

## 6. Recommended architecture for this tracker

A standalone, statically hosted single-page app for Phase One (as built), with every page reading the same records through one store and one analytics layer. Storage sits behind a `DataRepository` interface so it can be swapped for the Workbench's PostgreSQL API, or an approved SQL Server, Dataverse or SharePoint service, without touching UI code. Details are in [ARCHITECTURE.md](ARCHITECTURE.md).

## 7. Future migration considerations

- Do not key on B&P number: the tracker stores refreshes as separate records sharing a B&P. A unique constraint on `number` (as in both existing schemas) would need relaxing or a revision column.
- Complexity snapshots must keep their `configVersion` so historical tiers stay reproducible after a migration.
- Employee colour and display name are presentation preferences. Store them on the user or profile record, not on proposals.
- Migrating Excel history should go through the tracker's import validation: duplicate detection, refresh confirmation, and treating missing values as missing rather than zero.

## Limitations of this audit

- Only repositories visible to this GitHub account were inspected. Any DRS Hub or Proposal Hub hosted elsewhere (corporate GitHub, Azure DevOps, SharePoint) was not reachable.
- The established Excel complexity formula could not be inspected, so the brief's provisional normalised methodology is implemented (see the README).
