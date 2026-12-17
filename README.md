# B&P Proposal Tracker

**v0.2.** Intended to be integrated with the IPT Proposal Hub (not connected yet).

> **DEMONSTRATION ONLY — SYNTHETIC SAMPLE DATA.** This is not an officially deployed Leonardo DRS system and is not approved or endorsed by Leonardo DRS. Every proposal record, B&P number, part number, assignment and performance metric is fictional.

One application in place of three separate tools: the Microsoft Teams action-item board, the Excel B&P tracker with complexity scoring, and individual and team performance reporting. A proposal is entered once. The board, the category trackers and every analytic read that same record.

## What's in it

| Area | Highlights |
|---|---|
| **Overview** | Seven KPIs: active, due this week, overdue, completed this month, on-time and first-pass (YTD), and LTAs against the yearly goal. Workload by employee and category, active proposals by category, overdue and upcoming lists, high-complexity work in flight, recent activity. Every number opens the matching filtered records. |
| **Action Item Board** | A bucket per employee in their color, with active and overdue counts and Add Task. Proposals and miscellaneous action items share the buckets. Drag to reorder or reassign; drag bucket headers to reorder buckets. The completion checkbox comes with an undo toast. Each bucket has a collapsible Completed Tasks section with reopen. Filters cover employee, category, tag, tier and due window; a type slider switches between All, Originals, Refreshes and Miscellaneous; Sort orders cards by due date, kickoff or complexity (either direction) or your own drag order. Search covers B&P, part number, titles, notes and checklists. Part numbers are editable on the card. Cards show collaborators and checklist progress. |
| **New Action** | One button for all new work. The slider defaults to **New proposal**; slide to **Miscellaneous** for non-proposal work (onboarding a supplier, building a tool) with a title, details, owner, collaborators, tags, optional dates and a checklist. |
| **Refreshes** | A refresh goes on the existing card: open the completed proposal and click **Add refresh**, enter the date it was requested and the new due date, and optionally a new part number or owner. The card returns to the board; the finished round is kept, so its on-time, accuracy and complexity results still count, and analytics count each completed refresh round. Part number changes are logged in the activity. |
| **Collaborators** | Any proposal or action item can list teammates who share it. Each person listed is credited in full in Individual analytics and per-person charts; team totals count the proposal once, and a yellow **Shared** slice shows how many (and what share) were shared. |
| **Live team workspace** | With the sync server configured, everyone who opens the site works on the same data. Changes (completions, moves, notes, new items) appear for everyone within about a second, like Teams. The header shows Live and how many people are online. There is no login; each browser picks a name once for notes and activity. |
| **Proposal Tracker** | A tab per proposal type (Spares, Repairs, Production and Commercial Nuclear to start with), each with the columns specified for it in the brief. Inline editing of dates, owner, part number, scores (definitions shown in the picker) and Range BOMs. Click a weighted score for its full breakdown. Also: frozen B&P column, sticky headers, columns you can rename, reorder, resize and hide from their headings, extra columns (tags, refresh, raw and adjusted OTD, exception, first-pass, lead time, original), density toggle, sorting, filters, multi-select bulk reassign, tag and complete, CSV export, and CSV import with mapping, preview, validation and duplicate checks. |
| **Older-year data** | Import an Excel workbook (.xlsx, pick the sheet) or CSV even when its columns are different. Titles don't need to match: the importer recognizes common names (BNP #, Analyst, Date Due, Completed On…), finds the title row under any heading, and lets you choose what each column is, put it in a custom column, or create a new custom column from it. Names not on the team can be added as archived former members, matched to someone, or skipped. Anything a sheet never tracked (complexity scores, Range BOMs, first-pass accuracy) shows as **N/A** and is left out of those analytics instead of counting as unscored or accurate; scoring it later makes it count. You can also mark a record N/A by hand. |
| **Editable columns** | Every tracker, including LTAs, has its own column setup. Rename, reorder, hide or show any column, or add your own (text, number, date, dropdown or checkbox), from the column heading, the **Columns** button or **Configuration → Tracker columns**. A new column can go on several trackers at once. Values are edited in the table, the proposal drawer or the LTA form, are included in CSV export, and are kept when a column is hidden. The setup is shared with everyone in live mode, and can be reset to the standard columns; column widths are per browser. |
| **Proposal drawer** | Details (with collaborators, checklist and refresh history), Complexity (a live 1–5 scorer with definitions, weighted contributions, Range BOM points and a tier scale), Performance (raw and adjusted on-time, delivery exceptions, first-pass accuracy, lead time), Notes (timestamped, pinned, edited, copied) and the automatic Activity history. Also Add refresh and delete. |
| **Price agreements** | Supplier price agreements of 6 months or more: supplier, part numbers, program, an owner and optional collaborators (teammates, Supply Chain Project Managers, buyers or others), the date it was received, an optional expiration date (with 6-month and 1, 2, 3 or 5-year shortcuts), and a link or folder path to where the signed agreement is saved. The file itself is never stored. An agreement running 12 months or more, or with no end date, is an LTA automatically; a shorter one can be marked as an LTA with its toggle. Only LTAs count toward the yearly goal (15 by default, set in **Configuration → Goals**), unless **Counts toward our goal** is unchecked. The page shows the goal bar, counts of active, expiring-soon and expired agreements, search, filters by type (LTAs or other), status, person, year and goal, CSV export, and an Excel or CSV import that checks every row before adding it. Sample agreements can be removed in one click. |
| **Alternate sources** | Every supplier known to be able to supply a part, listed together by part: part number, supplier, date added, who added it (filled in) and notes. Search, sort by part or newest, CSV export and the same Excel or CSV import. Sources already on a price agreement are marked. |
| **Goals** | Yearly goals for the team, set in **Configuration → Goals**: LTAs, completed proposals, on-time delivery, first-pass accuracy, average lead time, completed refreshes, or anything else with progress typed in by hand. A goal can have a different target each year, apply to one year or every year, and be limited to some proposal types. Goals are for the team unless **Also an individual goal** is turned on, which adds a target per person. They show on the Overview and in Analytics. |
| **Analytics: Team** | Month, YTD, full-year and custom periods; employee, category, tier and refresh filters; comparison with the previous equivalent period, shown only when the data covers it. Category mix, individual contribution, contribution by category (four donuts), the three headline metrics side by side (on-time, first-pass and LTAs; when LTAs are also an individual goal, a sliding switch shows either one), an individual comparison that includes LTAs and complexity context, lead time min/avg/max (calendar or business days), volume (grouped or stacked), refresh analysis and complexity mix. A Long-term agreements section shows goal progress with a running total against the even pace, LTAs by person (owner and collaborator) for the period, and an expiration watch. Year trends: demand vs completion, monthly completions by employee, monthly category volume, and performance trends. Chart segments and counts drill down to the underlying records. |
| **PDF reports** | **Download PDF** on Analytics saves the view you're looking at (Team, or one person's Individual view) for the selected period and filters. It's a landscape Letter report with a header, the demonstration disclaimer and page numbers, laid out at desktop width even when exported from a phone. |
| **Analytics: Individual** | Employee selector; eight KPIs including LTAs and active workload; volume, category mix, refreshes, complexity mix, on-time with exception detail, first-pass, lead time, monthly trends, a filterable proposal history, and the person's LTAs as owner and collaborator. |
| **About** | What the site is, the sample-data notice, where data is stored and who to contact, plus update notes anyone on the site can add, edit or remove (with undo). The newest note's version is shown as the current version. Resetting the sample data keeps the notes. |
| **Configuration** | Team (add, edit, color, reorder, archive), proposal types (add, rename, color, reorder, archive or remove; Range BOM and Planning Start applicability, lead-time baseline, criteria), tracker columns, yearly goals, tags (create, rename, color, reorder, archive), complexity scoring (an editable matrix with validation, a live calculator, versioning, load-as-draft, restore original, and controlled recalculation), analytics settings, and data management (CSV import and export, analytics summary export, JSON backup and restore, reset). |

## Complexity scoring (as implemented)

The brief's provisional normalized method is used, because the established workbook formula was not available to audit:

```
normalized    = (score − 1) / 4
contribution  = normalized × weight            (weights are points totaling 100)
base          = Σ contributions
final         = min(base + Range BOM points, 100)
tier          = tier containing round(final)    (the unrounded score is kept)
```

Weights: Line Items 40, Commodity 15, Supplier 5, Obsolescence 35, Other Engineering 5. Range BOMs: 0–1 → +0, 2–3 → +5, 4–5 → +7, 6–7 → +9, 8+ → +9 (provisional). Range BOMs apply to Spares, Production and Commercial Nuclear, and not to Repairs. Tiers: C1 0–10, C2 11–35, C3 36–60, C4 61–80, C5 81–100. The brief's worked example (3/4/2/3/2 with 4 Range BOMs → 58.25 → C3) is a unit test.

## Running locally

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 211 unit, workflow and regression tests
npm run build      # static site in dist/
```

Requires Node 20 or later. The first load generates the deterministic synthetic dataset (about 300 proposals with their refresh rounds over 14 months, plus a few miscellaneous action items), anchored to today's date. **Configuration → Data management → Reset** regenerates it.

### Live sync server (optional)

`server/` is a Cloudflare Worker with one Durable Object that stores the shared dataset and relays changes over WebSockets.

```bash
cd server && npm install
npm run dev        # local server on http://127.0.0.1:8799
npm run deploy     # deploys to your Cloudflare account (wrangler login first)
```

Point the app at it with `VITE_SYNC_URL` (for local development, put `VITE_SYNC_URL=http://127.0.0.1:8799` in `.env.development.local`). Without it, data stays in each browser. Allowed browser origins are set in `server/wrangler.jsonc`.

## Hosting and updates

`.github/workflows/deploy.yml` type-checks, runs the tests, builds and publishes `dist/` to GitHub Pages on every push to `main`. The repository variable `SYNC_URL` (Settings → Secrets and variables → Actions → Variables) turns on the live team workspace; leave it unset for a browser-only demo. The hosted demo uses the Worker at `https://bp-tracker-sync.drs-source.workers.dev` (redeploy it with `cd server && npm run deploy`). To update the hosted demo, commit to `main` and push; the workflow redeploys automatically. If a push does not start a run, deploy manually from the repository's **Actions → Test, build and deploy to GitHub Pages → Run workflow**, or run `gh workflow run deploy.yml`.

The site uses relative asset paths and hash routes, so it works under `/<repo>/` and survives page refreshes.

## Important limitations

- **Shared data has no login.** With the sync server on, anyone with the link can view and change everything, and the data is stored on Cloudflare. Use synthetic data only until an approved DRS system with sign-in replaces this demo. Without the sync server, each browser keeps its own copy (IndexedDB).
- **Names are self-reported.** The name on notes and activity is chosen per browser, not an authenticated identity.
- **Conflicts are last-write-wins per record.** If two people edit the same proposal at the same moment, the later save wins; edits to different proposals never conflict.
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
- Whether the established Excel formula differs from the normalized method above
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
- CSV exports neutralize spreadsheet formula injection.
- Moving beyond a demonstration requires corporate IT and security approval, approved hosting, centralized authentication (for example Microsoft Entra ID), an authorized database and role-based access controls.

## License

Released under the [MIT License](LICENSE). MIT covers the code the publisher is entitled to license. Dependencies keep their own licenses, and the company names, logos and trademarks referenced in the app are not covered. All data in the app is synthetic.
