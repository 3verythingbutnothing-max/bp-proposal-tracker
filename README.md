# B&P Proposal Tracker

> **DEMONSTRATION ONLY — SYNTHETIC SAMPLE DATA.** This is not an officially deployed Leonardo DRS system and is not approved or endorsed by Leonardo DRS. Every proposal record, B&P number, part number, assignment and performance metric is fictional.

One application in place of three separate tools: the Microsoft Teams action-item board, the Excel B&P tracker with complexity scoring, and individual and team performance reporting. A proposal is entered once. The board, the category trackers and every analytic read that same record.

## What's in it

| Area | Highlights |
|---|---|
| **Overview** | Six KPIs: active, due this week, overdue, completed this month, on-time and first-pass (YTD). Workload by employee and category, active proposals by category, overdue and upcoming lists, high-complexity work in flight, recent activity. Every number opens the matching filtered records. |
| **Action Item Board** | A bucket per employee in their colour, with active and overdue counts and Add Task. Drag to reorder or reassign; drag bucket headers to reorder buckets. The completion checkbox comes with an undo toast. Each bucket has a collapsible Completed Tasks section with reopen. Filters cover employee, category, tag, tier, due window and originals vs refreshes, plus search across B&P, part number and notes. Click a name or avatar to change display name, initials or colour. |
| **Proposal Tracker** | Spares, Repairs, Production and Commercial Nuclear tabs, each with the columns specified for it in the brief. Inline editing of dates, owner, part number, scores (definitions shown in the picker) and Range BOMs. Click a weighted score for its full breakdown. Also: frozen B&P column, sticky headers, resizable and hideable columns, extra columns (tags, refresh, raw and adjusted OTD, exception, first-pass, lead time, original), density toggle, sorting, filters, multi-select bulk reassign, tag and complete, CSV export, and CSV import with mapping, preview, validation and duplicate checks. |
| **Proposal drawer** | Details, Complexity (a live 1–5 scorer with definitions, weighted contributions, Range BOM points and a tier scale), Performance (raw and adjusted on-time, delivery exceptions, first-pass accuracy, lead time), Notes (timestamped, pinned, edited, copied) and the automatic Activity history. Also create-refresh and delete. |
| **Analytics: Team** | Month, YTD, full-year and custom periods; employee, category, tier and refresh filters; comparison with the previous equivalent period, shown only when the data covers it. Category mix, individual contribution, contribution by category (four donuts), on-time and first-pass donuts, a side-by-side comparison with complexity context, lead time min/avg/max (calendar or business days), volume (grouped or stacked), refresh analysis and complexity mix. Year trends: demand vs completion, monthly completions by employee, monthly category volume, and performance trends. Chart segments and counts drill down to the underlying records. |
| **PDF reports** | **Download PDF** on Analytics saves the view you're looking at (Team, or one person's Individual view) for the selected period and filters. It's a landscape Letter report with a header, the demonstration disclaimer and page numbers, laid out at desktop width even when exported from a phone. |
| **Analytics: Individual** | Employee selector; seven KPIs including active workload; volume, category mix, refreshes, complexity mix, on-time with exception detail, first-pass, lead time, monthly trends, and a filterable proposal history. |
| **Configuration** | Team (add, edit, colour, reorder, archive), categories (name, colour, Range BOM and Planning Start applicability, lead-time baseline, criteria), tags (create, rename, colour, reorder, archive), complexity scoring (an editable matrix with validation, a live calculator, versioning, load-as-draft, restore original, and controlled recalculation), analytics settings, and data management (CSV import and export, analytics summary export, JSON backup and restore, reset). |

## Complexity scoring (as implemented)

The brief's provisional normalised method is used, because the established workbook formula was not available to audit:

```
normalised    = (score − 1) / 4
contribution  = normalised × weight            (weights are points totalling 100)
base          = Σ contributions
final         = min(base + Range BOM points, 100)
tier          = tier containing round(final)    (the unrounded score is kept)
```

Weights: Line Items 40, Commodity 15, Supplier 5, Obsolescence 35, Other Engineering 5. Range BOMs: 0–1 → +0, 2–3 → +5, 4–5 → +7, 6–7 → +9, 8+ → +9 (provisional). Range BOMs apply to Spares, Production and Commercial Nuclear, and not to Repairs. Tiers: C1 0–10, C2 11–35, C3 36–60, C4 61–80, C5 81–100. The brief's worked example (3/4/2/3/2 with 4 Range BOMs → 58.25 → C3) is a unit test.

## Running locally

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 95 unit, workflow and regression tests
npm run build      # static site in dist/
```

Requires Node 20 or later. The first load generates the deterministic synthetic dataset (about 350 proposals over 14 months), anchored to today's date, and saves it in the browser's IndexedDB. **Configuration → Data management → Reset** regenerates it.

## Hosting and updates

`.github/workflows/deploy.yml` type-checks, runs the tests, builds and publishes `dist/` to GitHub Pages on every push to `main`. To update the hosted demo, commit to `main` and push; the workflow redeploys automatically. If a push does not start a run, deploy manually from the repository's **Actions → Test, build and deploy to GitHub Pages → Run workflow**, or run `gh workflow run deploy.yml`.

The site uses relative asset paths and hash routes, so it works under `/<repo>/` and survives page refreshes.

## Important limitations

- **Browser-local data only.** GitHub Pages is static hosting. Each visitor's changes live in their own browser (IndexedDB) and are not shared or synchronised. This is not a multi-user system.
- **No authentication.** The "user" shown on notes is a simulated name set in Configuration, not an identity.
- **CSV, not .xlsx.** Import reads CSV or TSV (Excel → Save As → CSV UTF-8, one file per category sheet). Exports are UTF-8 CSV with a BOM, so Excel opens them directly.
- **Drag and drop uses the HTML5 API**, which works with a mouse. On touch devices, reassign from the proposal drawer.
- Reporting uses calendar years. A fiscal-year offset is not implemented.

## Business-rule assumptions

1. Kickoff date is used as the proposal receipt date for demand metrics. Swap it in `incomingIn()` if an authoritative received date exists (the DRS Hub has `dateReceived`).
2. A documented delivery exception counts a late proposal as on time in the adjusted KPI, with no approval workflow. The raw status is always kept and can be toggled off in Configuration.
3. Originals and refreshes are separate work events in the completed count. Filters can exclude either.
4. Completed work is credited to the owner at completion (`completedBy`).
5. A refresh is never treated as a first-pass accuracy failure.
6. Lead time for Repairs starts at the Planning Start Date. When that date is missing, the record is excluded, never replaced with another date.
7. Business days are Monday–Friday minus configured holidays, counted after the start date up to and including the end date.
8. "Due this week" is Monday–Sunday of the current week and excludes items already overdue.

## Decisions needed from stakeholders

- The final rule for 8+ Range BOMs (currently +9, marked provisional)
- Confirmation of the provisional Supplier definitions for scores 2 and 4
- Whether the established Excel formula differs from the normalised method above
- Whether delivery exceptions need an approval step, and who may record them
- The authoritative receipt date field
- Whether a fiscal year is needed for reporting
- The approved hosting and database for a shared version (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#phase-two-shared-multi-user-application))

## Documentation

- [docs/AUDIT.md](docs/AUDIT.md): audit of the existing DRS Hub and Proposal Workbench repositories
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): data model, data access layer, analytics layer, Phase Two backend options

## Security notes

- Synthetic data only. Do not enter real B&P numbers, part numbers, supplier names, controlled technical information or employee performance data.
- No credentials, API keys or third-party network calls; fonts are bundled.
- CSV exports neutralise spreadsheet formula injection.
- Moving beyond a demonstration requires corporate IT and security approval, approved hosting, centralised authentication (for example Microsoft Entra ID), an authorised database and role-based access controls.
