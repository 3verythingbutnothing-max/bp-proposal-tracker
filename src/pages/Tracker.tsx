import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Row } from '../domain/analytics';
import { downloadText, toCSV } from '../domain/csv';
import { fmtDate, isValidISO, todayISO } from '../domain/dates';
import { computeComplexity, effectiveScore, scoreFromCount } from '../domain/scoring';
import type { CategoryId, Criterion, CriterionId, CustomColumn, CustomColumnType, CustomValue, Proposal, RefreshMode, Score, TierCode } from '../domain/types';
import { useLookups, type Lookups } from '../state/hooks';
import { store, useData, useCurrentRows } from '../state/store';
import { openProposal, setUI, toast, useUI } from '../state/ui';
import { undoable } from '../ui/actions';
import { ComplexityResultBar } from '../ui/ComplexityScorer';
import { CustomColumnModal, columnsFor, formatCustom, removeColumn, typeLabel } from '../ui/CustomColumns';
import { IconCheck, IconColumns, IconDownload, IconEdit, IconExternal, IconPlus, IconRefresh, IconSearch, IconTrash, IconUpload, IconX } from '../ui/icons';
import { ImportWizard } from '../ui/ImportWizard';
import { SlideIndicator, useSlideIndicator } from '../ui/slide';
import { Avatar, Button, Checkbox, IconButton, MultiSelect, Popover, Segmented, Select, TagChip, TierBadge, cx, usePopover } from '../ui/primitives';

type BuiltinKey =
  | 'bpNumber' | 'assignee' | 'kickoff' | 'planningStart' | 'due' | 'completed' | 'part'
  | CriterionId | 'rangeBoms' | 'weighted' | 'tier' | 'notes'
  | 'tags' | 'refresh' | 'status' | 'otdRaw' | 'otdAdj' | 'exception' | 'firstPass' | 'leadTime' | 'original';
/** Team-defined columns use "cc:<column id>". */
type CustomKey = `cc:${string}`;
type ColKey = BuiltinKey | CustomKey;

const customKey = (id: string): CustomKey => `cc:${id}`;
const isCustomKey = (k: ColKey): k is CustomKey => k.startsWith('cc:');

interface ColDef {
  key: ColKey;
  label: string;
  width: number;
  align?: 'right' | 'center';
  sort?: (r: Row) => string | number | null;
}

const BASE_ORDER: Record<CategoryId, BuiltinKey[]> = {
  spares: ['bpNumber', 'assignee', 'kickoff', 'due', 'completed', 'part', 'lineItems', 'commodity', 'supplier', 'obsolescence', 'otherEng', 'rangeBoms', 'weighted', 'tier', 'notes'],
  repairs: ['bpNumber', 'assignee', 'kickoff', 'planningStart', 'due', 'completed', 'part', 'lineItems', 'commodity', 'supplier', 'obsolescence', 'otherEng', 'weighted', 'tier', 'notes'],
  production: ['bpNumber', 'assignee', 'kickoff', 'due', 'completed', 'part', 'lineItems', 'commodity', 'supplier', 'obsolescence', 'otherEng', 'rangeBoms', 'weighted', 'tier', 'notes'],
  nuclear: ['bpNumber', 'assignee', 'kickoff', 'due', 'completed', 'part', 'lineItems', 'commodity', 'supplier', 'obsolescence', 'otherEng', 'rangeBoms', 'weighted', 'tier', 'notes'],
};
const OPTIONAL: BuiltinKey[] = ['tags', 'refresh', 'status', 'otdRaw', 'otdAdj', 'exception', 'firstPass', 'leadTime', 'original'];

const CUSTOM_WIDTH: Record<CustomColumnType, number> = { text: 190, number: 124, date: 136, select: 170, checkbox: 116 };

function colDefs(L: Lookups, custom: CustomColumn[]): Record<ColKey, ColDef> {
  const defs = builtinDefs(L) as Record<ColKey, ColDef>;
  for (const c of custom) {
    const key = customKey(c.id);
    defs[key] = {
      key,
      label: c.name,
      width: CUSTOM_WIDTH[c.type],
      align: c.type === 'number' ? 'right' : c.type === 'checkbox' ? 'center' : undefined,
      sort: (r) => {
        const v = r.p.custom?.[c.id];
        if (v == null || v === '') return null;
        if (c.type === 'checkbox') return v ? 1 : 0;
        if (c.type === 'number') return Number(v);
        if (c.type === 'select') return c.options.indexOf(String(v)) + 1 || 9999;
        return String(v).toLowerCase();
      },
    };
  }
  return defs;
}

function builtinDefs(L: Lookups): Record<BuiltinKey, ColDef> {
  const crit = (id: CriterionId, label: string): ColDef => ({
    key: id,
    label,
    width: 112,
    align: 'center',
    sort: (r) => effectiveScore(L.config.criteria.find((c) => c.id === id)!, r.p.complexity),
  });
  return {
    bpNumber: { key: 'bpNumber', label: 'B&P Number', width: 168, sort: (r) => r.p.bpNumber },
    assignee: { key: 'assignee', label: 'Assigned To', width: 150, sort: (r) => L.empById.get(r.p.assigneeId)?.displayName ?? '' },
    kickoff: { key: 'kickoff', label: 'Kickoff Date', width: 128, sort: (r) => r.p.kickoffDate },
    planningStart: { key: 'planningStart', label: 'Planning Start Date', width: 150, sort: (r) => r.p.planningStartDate },
    due: { key: 'due', label: 'Due Date', width: 128, sort: (r) => r.p.dueDate },
    completed: { key: 'completed', label: 'Date Completed', width: 140, sort: (r) => r.p.completedDate },
    part: { key: 'part', label: 'Part Number', width: 150, sort: (r) => r.p.partNumber },
    lineItems: crit('lineItems', 'Line Item Score'),
    commodity: crit('commodity', 'Commodity Group Score'),
    supplier: crit('supplier', 'New Supplier Score'),
    obsolescence: crit('obsolescence', 'Obsolescence Score'),
    otherEng: crit('otherEng', 'Other Eng. Support Score'),
    rangeBoms: { key: 'rangeBoms', label: 'Range BOMs', width: 104, align: 'center', sort: (r) => r.p.complexity.rangeBoms },
    weighted: { key: 'weighted', label: 'Weighted Complexity', width: 132, align: 'right', sort: (r) => r.complexity.final },
    tier: { key: 'tier', label: 'Complexity Tier', width: 150, sort: (r) => r.complexity.tier },
    notes: { key: 'notes', label: 'Notes', width: 300, sort: (r) => r.p.notes.length },
    tags: { key: 'tags', label: 'Tags', width: 220 },
    refresh: { key: 'refresh', label: 'Refresh', width: 96, align: 'center', sort: (r) => (r.p.isRefresh ? 1 : 0) },
    status: { key: 'status', label: 'Status', width: 116, sort: (r) => r.p.status },
    otdRaw: { key: 'otdRaw', label: 'On Time (Raw)', width: 124, sort: (r) => (r.onTimeRaw == null ? null : Number(r.onTimeRaw)) },
    otdAdj: { key: 'otdAdj', label: 'On Time (Adjusted)', width: 146, sort: (r) => (r.onTimeAdjusted == null ? null : Number(r.onTimeAdjusted)) },
    exception: { key: 'exception', label: 'Delivery Exception', width: 210, sort: (r) => r.p.deliveryException?.reason ?? null },
    firstPass: { key: 'firstPass', label: 'First-Pass Accuracy', width: 160, sort: (r) => r.p.firstPass.status },
    leadTime: { key: 'leadTime', label: 'Lead Time (days)', width: 132, align: 'right', sort: (r) => r.leadTime },
    original: { key: 'original', label: 'Original Proposal', width: 170, sort: (r) => r.p.originalId },
  };
}

const LS_KEY = 'bp-tracker:table:';

interface TablePrefs {
  hidden: ColKey[];
  shown: ColKey[];
  widths: Partial<Record<ColKey, number>>;
}

function loadPrefs(cat: CategoryId): TablePrefs {
  try {
    const raw = localStorage.getItem(LS_KEY + cat);
    if (raw) return { hidden: [], shown: [], widths: {}, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { hidden: [], shown: [], widths: {} };
}

export function Tracker() {
  const L = useLookups();
  const route = useUI((s) => s.route);
  const sub = (route.path[1] as CategoryId) || 'spares';
  const cat = L.catById.get(sub) ?? L.categories[0];
  const rows = useCurrentRows();
  const counts = useMemo(() => {
    const m: Record<string, { active: number; total: number }> = {};
    for (const c of L.categories) m[c.id] = { active: 0, total: 0 };
    for (const r of rows) {
      m[r.p.category].total++;
      if (r.p.status === 'active') m[r.p.category].active++;
    }
    return m;
  }, [rows, L.categories]);
  const tabSlide = useSlideIndicator<HTMLElement>(cat.id);
  const [importOpen, setImportOpen] = useState(false);
  const exportRef = useRef<(() => void) | null>(null);
  return (
    <div className="page page-tracker">
      <div className="page-head">
        <h1>Proposal Tracker</h1>
      </div>
      <div className="tabs-row">
        <nav ref={tabSlide.ref} className="subtabs" aria-label="Proposal categories">
          <SlideIndicator box={tabSlide.box} animate={tabSlide.animate} variant="underline" className="tab-underline" style={{ background: cat.color }} />
          {L.categories.map((c) => (
            <a key={c.id} href={`#/tracker/${c.id}`} className={cx('subtab', c.id === cat.id && 'is-active')} data-active={c.id === cat.id} style={{ ['--cat' as string]: c.color }} aria-current={c.id === cat.id ? 'page' : undefined}>
              <span className="cat-swatch" />
              {c.name}
              <span className="subtab-count">{counts[c.id]?.active ?? 0} active</span>
            </a>
          ))}
        </nav>
        <div className="tabs-row-actions">
          <Button size="sm" icon={<IconUpload size={16} />} onClick={() => setImportOpen(true)}>
            Import
          </Button>
          <Button size="sm" icon={<IconDownload size={16} />} onClick={() => exportRef.current?.()}>
            Export CSV
          </Button>
          <Button size="sm" variant="primary" icon={<IconPlus size={16} />} onClick={() => setUI({ newProposal: { category: cat.id } })}>
            Add {cat.name}
          </Button>
        </div>
      </div>
      <div className="tracker-body" key={cat.id}>
        <TrackerTable category={cat.id} exportRef={exportRef} />
      </div>
      <ImportWizard open={importOpen} onClose={() => setImportOpen(false)} defaultCategory={cat.id} />
    </div>
  );
}

function TrackerTable({ category, exportRef }: { category: CategoryId; exportRef: React.MutableRefObject<(() => void) | null> }) {
  const L = useLookups();
  const rows = useCurrentRows();
  const density = useData((d) => d.settings.density);
  const allCustom = useData((d) => d.settings.customColumns);
  const custom = useMemo(() => columnsFor(allCustom, category), [allCustom, category]);
  const defs = useMemo(() => colDefs(L, custom), [L, custom]);
  const cat = L.catById.get(category)!;
  const [colModal, setColModal] = useState<{ column: CustomColumn | null } | null>(null);
  const [prefs, setPrefs] = useState<TablePrefs>(() => loadPrefs(category));
  useEffect(() => localStorage.setItem(LS_KEY + category, JSON.stringify(prefs)), [prefs, category]);
  const [status, setStatus] = useState<'all' | 'active' | 'completed'>('all');
  const [search, setSearch] = useState('');
  const [emps, setEmps] = useState<string[]>([]);
  const [tiers, setTiers] = useState<(TierCode | 'none' | 'na')[]>([]);
  const [refresh, setRefresh] = useState<RefreshMode>('all');
  const [sort, setSort] = useState<{ key: ColKey; dir: 1 | -1 } | null>({ key: 'kickoff', dir: -1 });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const colsPop = usePopover();

  const builtin: BuiltinKey[] = [...BASE_ORDER[category].filter((k) => !(k === 'rangeBoms' && !cat.rangeBomsApply)), ...(cat.rangeBomsApply && !BASE_ORDER[category].includes('rangeBoms') ? (['rangeBoms'] as BuiltinKey[]) : []), ...OPTIONAL];
  const customKeys = custom.map((c) => customKey(c.id));
  // Custom columns sit after the standard ones, before the optional extras.
  const order: ColKey[] = [...builtin.filter((k) => !OPTIONAL.includes(k)), ...customKeys, ...OPTIONAL];
  const isOn = (k: ColKey) => k === 'bpNumber' || (OPTIONAL.includes(k as BuiltinKey) ? prefs.shown.includes(k) : !prefs.hidden.includes(k));
  const visible = order.filter(isOn);
  const toggleCol = (k: ColKey) =>
    setPrefs((p) => {
      const on = isOn(k);
      return OPTIONAL.includes(k as BuiltinKey)
        ? { ...p, shown: on ? p.shown.filter((x) => x !== k) : [...p.shown, k] }
        : { ...p, hidden: on ? [...p.hidden, k] : p.hidden.filter((x) => x !== k) };
    });
  const width = (k: ColKey) => prefs.widths[k] ?? defs[k].width;

  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    let out = rows.filter((r) => r.p.category === category);
    if (status !== 'all') out = out.filter((r) => r.p.status === status);
    if (emps.length) out = out.filter((r) => emps.includes(r.p.assigneeId));
    if (tiers.length) out = out.filter((r) => tiers.includes(r.complexity.notTracked ? 'na' : r.complexity.tier ?? 'none'));
    if (refresh === 'original') out = out.filter((r) => !r.p.isRefresh);
    if (refresh === 'refresh') out = out.filter((r) => r.p.isRefresh);
    if (s) out = out.filter((r) => r.p.bpNumber.toLowerCase().includes(s) || r.p.partNumber.toLowerCase().includes(s) || r.p.notes.some((n) => n.text.toLowerCase().includes(s)));
    if (sort) {
      const f = defs[sort.key]?.sort;
      if (f)
        out = [...out].sort((a, b) => {
          const va = f(a);
          const vb = f(b);
          if (va == null && vb == null) return 0;
          if (va == null) return 1; // blanks last regardless of direction
          if (vb == null) return -1;
          return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
        });
    }
    return out;
  }, [rows, category, status, emps, tiers, refresh, search, sort, defs]);

  // Clear selection of rows no longer visible.
  useEffect(() => {
    setSelected((s) => {
      const ids = new Set(list.map((r) => r.p.id));
      const next = new Set([...s].filter((id) => ids.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [list]);

  const exportCSV = (only?: Set<string>) => {
    const data = only ? list.filter((r) => only.has(r.p.id)) : list;
    const keys = visible;
    const out = [keys.map((k) => defs[k].label), ...data.map((r) => keys.map((k) => csvValue(k, r, L, custom)))];
    downloadText(`bp-tracker-${cat.name.toLowerCase().replace(/\s+/g, '-')}-${todayISO()}.csv`, toCSV(out));
    toast(`Exported ${data.length} row${data.length === 1 ? '' : 's'}`);
  };

  exportRef.current = () => exportCSV();

  const onResize = (k: ColKey, startX: number) => {
    const start = width(k);
    const move = (e: PointerEvent) => setPrefs((p) => ({ ...p, widths: { ...p.widths, [k]: Math.max(72, Math.round(start + e.clientX - startX)) } }));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing');
    };
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const allSel = list.length > 0 && list.every((r) => selected.has(r.p.id));
  const someSel = selected.size > 0;
  const totalWidth = 44 + visible.reduce((s, k) => s + width(k), 0);

  return (
    <>
      <div className="filter-bar">
        <div className="search-box">
          <IconSearch size={17} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${cat.name}`} aria-label={`Search ${cat.name}`} />
          {search && (
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => setSearch('')} aria-label="Clear search">
              <IconX size={14} />
            </button>
          )}
        </div>
        <Segmented
          size="sm"
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: 'Active' },
            { value: 'completed', label: 'Completed' },
          ]}
        />
        <MultiSelect label="Assigned" options={L.employees.map((e) => ({ value: e.id, label: e.displayName, color: e.color }))} value={emps} onChange={setEmps} />
        <MultiSelect label="Tier" options={[...L.config.tiers.map((t) => ({ value: t.code as TierCode | 'none' | 'na', label: `${t.code} ${t.label}`, color: t.color })), { value: 'none' as const, label: 'Unscored' }, { value: 'na' as const, label: 'N/A (not tracked)' }]} value={tiers} onChange={setTiers} />
        <Segmented size="sm" label="Refresh filter" value={refresh} onChange={setRefresh} options={[{ value: 'all', label: 'All' }, { value: 'original', label: 'Originals' }, { value: 'refresh', label: 'Refreshes' }]} />
        <span className="filter-spacer" />
        <Button size="sm" icon={<IconColumns size={16} />} onClick={colsPop.toggle} aria-expanded={colsPop.open}>
          Columns
        </Button>
        <Popover anchor={colsPop.anchor} open={colsPop.open} onClose={colsPop.close} align="end" width={290}>
          <div className="pop-section">
            <span className="field-label">Row density</span>
            <Segmented size="sm" label="Row density" value={density} onChange={(v) => store.updateSettings({ density: v })} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
          </div>
          <div className="cols-section-label">
            <span>Custom columns</span>
            <span className="opt-hint">Shared</span>
          </div>
          <div className="option-list cols-list">
            {custom.map((c) => {
              const k = customKey(c.id);
              const on = isOn(k);
              return (
                <div key={c.id} className="cols-row">
                  <button type="button" className={cx('option', on && 'is-on')} aria-pressed={on} onClick={() => toggleCol(k)}>
                    <span className="check-box">{on && <IconCheck size={13} />}</span>
                    <span className="opt-label">{c.name}</span>
                    <span className="opt-type">{typeLabel(c.type)}</span>
                  </button>
                  <IconButton className="icon-btn-sm" label={`Edit ${c.name}`} onClick={() => { colsPop.close(); setColModal({ column: c }); }}>
                    <IconEdit size={15} />
                  </IconButton>
                  <IconButton className="icon-btn-sm" label={`Remove ${c.name}`} onClick={() => removeColumn(c)}>
                    <IconTrash size={15} />
                  </IconButton>
                </div>
              );
            })}
            {!custom.length && <div className="cols-empty">No custom columns on {cat.name} yet.</div>}
          </div>
          <Button size="sm" className="cols-add" icon={<IconPlus size={15} />} onClick={() => { colsPop.close(); setColModal({ column: null }); }}>
            Add column
          </Button>
          <div className="cols-section-label">Standard columns</div>
          <div className="option-list cols-list">
            {builtin
              .filter((k) => k !== 'bpNumber')
              .map((k) => {
                const optional = OPTIONAL.includes(k);
                const on = isOn(k);
                return (
                  <button key={k} type="button" className={cx('option', on && 'is-on')} aria-pressed={on} onClick={() => toggleCol(k)}>
                    <span className="check-box">{on && <IconCheck size={13} />}</span>
                    <span className="opt-label">{defs[k].label}</span>
                    {optional && <span className="opt-hint">Extra</span>}
                  </button>
                );
              })}
          </div>
          <div className="pop-foot pop-foot-split">
            <button type="button" className="link-btn" onClick={() => setPrefs({ hidden: [], shown: [], widths: {} })}>
              Reset columns & widths
            </button>
            <a className="link-btn" href="#/config?section=columns" onClick={colsPop.close}>
              Manage
            </a>
          </div>
        </Popover>
      </div>

      <CustomColumnModal open={!!colModal} column={colModal?.column} defaultCategory={category} onClose={() => setColModal(null)} />

      {someSel && <BulkBar ids={[...selected]} onClear={() => setSelected(new Set())} onExport={() => exportCSV(selected)} />}

      <div className={cx('sheet', density === 'compact' && 'is-compact')}>
        <table className="sheet-table" style={{ width: totalWidth }}>
          <colgroup>
            <col style={{ width: 44 }} />
            {visible.map((k) => (
              <col key={k} style={{ width: width(k) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="sticky-col sel-col">
                <Checkbox checked={allSel} indeterminate={someSel && !allSel} onChange={(v) => setSelected(v ? new Set(list.map((r) => r.p.id)) : new Set())} label="Select all rows" />
              </th>
              {visible.map((k) => {
                const d = defs[k];
                const s = sort?.key === k ? sort.dir : 0;
                return (
                  <th key={k} className={cx(k === 'bpNumber' && 'sticky-col bp-col', d.align && `al-${d.align}`)} aria-sort={s === 1 ? 'ascending' : s === -1 ? 'descending' : 'none'}>
                    <button
                      type="button"
                      className="th-btn"
                      disabled={!d.sort}
                      onClick={() => setSort((cur) => (cur?.key !== k ? { key: k, dir: 1 } : cur.dir === 1 ? { key: k, dir: -1 } : null))}
                    >
                      <span>{d.label}</span>
                      <span className={cx('sort-ind', s !== 0 && 'is-on')}>{s === -1 ? '↓' : '↑'}</span>
                    </button>
                    <span className="col-resize" onPointerDown={(e) => { e.preventDefault(); onResize(k, e.clientX); }} onDoubleClick={() => setPrefs((p) => { const w = { ...p.widths }; delete w[k]; return { ...p, widths: w }; })} role="separator" aria-label={`Resize ${d.label}`} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.p.id} className={cx(selected.has(r.p.id) && 'is-selected', r.p.status === 'completed' && 'is-completed', r.overdue && 'is-overdue')}>
                <td className="sticky-col sel-col">
                  <Checkbox
                    checked={selected.has(r.p.id)}
                    onChange={(v) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (v) n.add(r.p.id);
                        else n.delete(r.p.id);
                        return n;
                      })
                    }
                    label={`Select ${r.p.bpNumber}`}
                  />
                </td>
                {visible.map((k) => (
                  <Cell key={k} col={k} row={r} L={L} custom={custom} align={defs[k].align} editing={editing === `${r.p.id}:${k}`} setEditing={(on) => setEditing(on ? `${r.p.id}:${k}` : null)} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && (
          <div className="sheet-empty">
            No {cat.name} proposals match.{' '}
            <button type="button" className="link-btn" onClick={() => { setSearch(''); setEmps([]); setTiers([]); setStatus('all'); setRefresh('all'); }}>
              Clear filters
            </button>
          </div>
        )}
      </div>
      <div className="sheet-foot">
        <span>
          {list.length} of {rows.filter((r) => r.p.category === category).length} {cat.name} proposals
        </span>
        <span className="muted">Click a cell to edit · changes save automatically · ⌘Z to undo</span>
      </div>
    </>
  );
}

function BulkBar({ ids, onClear, onExport }: { ids: string[]; onClear: () => void; onExport: () => void }) {
  const L = useLookups();
  const assign = usePopover();
  const tag = usePopover();
  const activeIds = ids.filter((id) => store.get(id)?.status === 'active');
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
      <b>{ids.length} selected</b>
      <Button size="sm" onClick={assign.toggle}>
        Reassign…
      </Button>
      <Popover anchor={assign.anchor} open={assign.open} onClose={assign.close} width={220}>
        <div className="menu">
          {L.activeEmployees.map((e) => (
            <button key={e.id} type="button" className="menu-item" onClick={() => { assign.close(); store.bulkUpdate(ids, () => ({ assigneeId: e.id }), `Reassign ${ids.length} proposals`); undoable(`${ids.length} proposals reassigned to ${e.displayName}`); }}>
              <Avatar employee={e} size={22} /> {e.displayName}
            </button>
          ))}
        </div>
      </Popover>
      <Button size="sm" onClick={tag.toggle}>
        Add tag…
      </Button>
      <Popover anchor={tag.anchor} open={tag.open} onClose={tag.close} width={240}>
        <div className="option-list">
          {L.activeTags.map((t) => (
            <button key={t.id} type="button" className="option" onClick={() => { tag.close(); store.bulkUpdate(ids, (p) => ({ tagIds: p.tagIds.includes(t.id) ? p.tagIds : [...p.tagIds, t.id] }), `Tag ${ids.length} proposals`); undoable(`Added ${t.name} to ${ids.length} proposals`); }}>
              <span className="opt-swatch" style={{ background: t.color }} />
              <span className="opt-label">{t.name}</span>
            </button>
          ))}
        </div>
      </Popover>
      <Button
        size="sm"
        disabled={!activeIds.length}
        onClick={() => {
          const today = todayISO();
          for (const id of activeIds) store.completeProposal(id, today);
          toast(`${activeIds.length} proposals completed`, { tone: 'success', action: { label: 'Undo', run: () => activeIds.forEach(() => store.undo()) } });
        }}
      >
        Mark complete{activeIds.length ? ` (${activeIds.length})` : ''}
      </Button>
      <Button size="sm" icon={<IconDownload size={15} />} onClick={onExport}>
        Export selected
      </Button>
      <button type="button" className="link-btn" onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}

/* ───────────── Cells ───────────── */

function csvValue(k: ColKey, r: Row, L: Lookups, custom: CustomColumn[]): string | number | null {
  const p = r.p;
  if (isCustomKey(k)) {
    const c = custom.find((x) => customKey(x.id) === k);
    const v = c ? p.custom?.[c.id] : null;
    return c ? (c.type === 'number' && typeof v === 'number' ? v : c.type === 'date' ? (v as string | null) ?? '' : formatCustom(c, v)) : '';
  }
  switch (k) {
    case 'bpNumber': return p.bpNumber;
    case 'assignee': return L.empById.get(p.assigneeId)?.displayName ?? '';
    case 'kickoff': return p.kickoffDate;
    case 'planningStart': return p.planningStartDate;
    case 'due': return p.dueDate;
    case 'completed': return p.completedDate;
    case 'part': return p.partNumber;
    case 'lineItems': case 'commodity': case 'supplier': case 'obsolescence': case 'otherEng':
      if (r.complexity.notTracked) return 'N/A';
      return effectiveScore(L.config.criteria.find((c) => c.id === k)!, p.complexity);
    case 'rangeBoms': return p.complexity.rangeBoms ?? (p.untracked?.includes('rangeBoms') ? 'N/A' : null);
    case 'weighted': if (r.complexity.notTracked) return 'N/A';
      return r.complexity.final == null ? '' : Math.round(r.complexity.final * 100) / 100;
    case 'tier': if (r.complexity.notTracked) return 'N/A';
      return r.complexity.tier ? `${r.complexity.tier} ${L.config.tiers.find((t) => t.code === r.complexity.tier)?.label ?? ''}` : 'Incomplete';
    case 'notes': return [...p.notes].sort((a, b) => a.at.localeCompare(b.at)).map((n) => `[${n.at.slice(0, 10)} ${n.author}] ${n.text}`).join(' | ');
    case 'tags': return p.tagIds.map((t) => L.tagById.get(t)?.name).filter(Boolean).join('; ');
    case 'refresh': return p.isRefresh ? 'Yes' : 'No';
    case 'status': return p.status === 'completed' ? 'Completed' : 'Active';
    case 'otdRaw': return r.onTimeRaw == null ? '' : r.onTimeRaw ? 'On time' : 'Late';
    case 'otdAdj': return r.onTimeAdjusted == null ? '' : r.onTimeAdjusted ? 'On time' : 'Late';
    case 'exception': return p.deliveryException?.reason ?? '';
    case 'firstPass': if (p.untracked?.includes('firstPass')) return 'N/A';
      return p.firstPass.status === 'accurate' ? 'First-pass accurate' : 'Corrections required';
    case 'leadTime': return r.leadTime;
    case 'original': return p.originalId ? store.get(p.originalId)?.bpNumber ?? '' : '';
  }
}

function Cell({ col, row, L, custom, align, editing, setEditing }: { col: ColKey; row: Row; L: Lookups; custom: CustomColumn[]; align?: string; editing: boolean; setEditing: (on: boolean) => void }) {
  const p = row.p;
  const up = (patch: Partial<Proposal>) => store.updateProposal(p.id, patch);
  const ref = useRef<HTMLTableCellElement>(null);
  const cc = isCustomKey(col) ? custom.find((x) => customKey(x.id) === col) : undefined;
  const editable: ColKey[] = ['assignee', 'kickoff', 'planningStart', 'due', 'completed', 'part', 'rangeBoms'];
  const isEditable = cc ? cc.type === 'text' || cc.type === 'number' || cc.type === 'date' : editable.includes(col) && !(col === 'completed' && p.status !== 'completed');
  const td = (content: ReactNode, extra?: string) => (
    <td
      ref={ref}
      className={cx(extra, align && `al-${align}`, isEditable && 'is-editable', editing && 'is-editing')}
      tabIndex={isEditable ? 0 : undefined}
      onClick={isEditable && !editing ? () => setEditing(true) : undefined}
      onKeyDown={(e) => {
        if (isEditable && !editing && (e.key === 'Enter' || e.key === 'F2')) {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      {content}
    </td>
  );
  const done = () => {
    setEditing(false);
    setTimeout(() => ref.current?.focus(), 0);
  };

  if (isCustomKey(col)) {
    if (!cc) return <td />;
    const v = p.custom?.[cc.id] ?? null;
    const set = (nv: CustomValue) => store.setCustomValue(p.id, cc.id, nv);
    const keys = (ev: React.KeyboardEvent<HTMLInputElement>) => {
      if (ev.key === 'Enter') ev.currentTarget.blur();
      if (ev.key === 'Escape') done();
    };
    switch (cc.type) {
      case 'checkbox':
        return (
          <td className="custom-check-cell">
            <Checkbox checked={v === true} onChange={(c) => set(c)} label={`${cc.name} for ${p.bpNumber}`} />
          </td>
        );
      case 'select':
        return (
          <td>
            <Select
              variant="cell"
              label={`${cc.name} for ${p.bpNumber}`}
              value={v == null ? '' : String(v)}
              placeholder="—"
              onChange={(nv) => set(nv || null)}
              options={[{ value: '', label: 'Not set' }, ...cc.options.map((o) => ({ value: o, label: o })), ...(v != null && !cc.options.includes(String(v)) ? [{ value: String(v), label: String(v), hint: 'Old choice' }] : [])]}
            />
          </td>
        );
      case 'date':
        return td(
          editing ? (
            <input type="date" className="cell-input" autoFocus defaultValue={v == null ? '' : String(v)} onBlur={(ev) => { const nv = ev.target.value; set(isValidISO(nv) ? nv : null); done(); }} onKeyDown={keys} />
          ) : (
            <span>{v ? fmtDate(String(v), true) : <span className="blank">—</span>}</span>
          ),
        );
      case 'number':
        return td(
          editing ? (
            <input type="number" className="cell-input al-right" autoFocus defaultValue={v == null ? '' : String(v)} onBlur={(ev) => { const raw = ev.target.value.trim(); const n = raw === '' ? null : Number(raw); set(n == null || !Number.isFinite(n) ? null : n); done(); }} onKeyDown={keys} />
          ) : (
            <span>{v == null ? <span className="blank">—</span> : Number(v).toLocaleString()}</span>
          ),
        );
      default:
        return td(
          editing ? (
            <input className="cell-input" autoFocus defaultValue={v == null ? '' : String(v)} onBlur={(ev) => { set(ev.target.value.trim() || null); done(); }} onKeyDown={keys} />
          ) : (
            <span title={v == null ? undefined : String(v)}>{v == null ? <span className="blank">—</span> : String(v)}</span>
          ),
        );
    }
  }

  switch (col) {
    case 'bpNumber':
      return (
        <td className="sticky-col bp-col">
          <button type="button" className="bp-link mono" onClick={() => openProposal(p.id)} title="Open proposal">
            {p.bpNumber}
            {p.isRefresh && <IconRefresh size={13} className="inline-icon" aria-label="Refresh" />}
            <IconExternal size={13} className="open-ind" />
          </button>
        </td>
      );
    case 'assignee': {
      const e = L.empById.get(p.assigneeId);
      return td(
        editing ? (
          <Select variant="cell" autoOpen label="Assigned to" value={p.assigneeId} onChange={(v) => up({ assigneeId: v })} onClose={done} options={L.employees.filter((x) => x.active || x.id === p.assigneeId).map((x) => ({ value: x.id, label: x.displayName, color: x.color }))} />
        ) : (
          <span className="emp-name"><Avatar employee={e} size={22} />{e?.displayName ?? '—'}</span>
        ),
      );
    }
    case 'kickoff':
    case 'planningStart':
    case 'due':
    case 'completed': {
      const field = ({ kickoff: 'kickoffDate', planningStart: 'planningStartDate', due: 'dueDate', completed: 'completedDate' } as const)[col];
      const v = p[field];
      return td(
        editing ? (
          <input
            type="date"
            className="cell-input"
            autoFocus
            defaultValue={v ?? ''}
            onBlur={(ev) => {
              const nv = ev.target.value;
              if (col === 'completed' && !nv) return done();
              if ((nv || null) !== v) up({ [field]: isValidISO(nv) ? nv : null } as Partial<Proposal>);
              done();
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur();
              if (ev.key === 'Escape') done();
            }}
          />
        ) : (
          <span className={cx(col === 'due' && row.overdue && 'text-bad')}>{v ? fmtDate(v, true) : <span className="blank">—</span>}</span>
        ),
      );
    }
    case 'part':
      return td(
        editing ? (
          <input className="cell-input mono" autoFocus defaultValue={p.partNumber} onBlur={(ev) => { if (ev.target.value.trim() !== p.partNumber) up({ partNumber: ev.target.value.trim() }); done(); }} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); if (ev.key === 'Escape') done(); }} />
        ) : (
          <span className="mono">{p.partNumber || <span className="blank">—</span>}</span>
        ),
      );
    case 'lineItems':
    case 'commodity':
    case 'supplier':
    case 'obsolescence':
    case 'otherEng':
      return <ScoreCell p={p} criterion={L.config.criteria.find((c) => c.id === col)!} />;
    case 'rangeBoms':
      return td(
        editing ? (
          <input type="number" min={0} className="cell-input al-center" autoFocus defaultValue={p.complexity.rangeBoms ?? ''} onBlur={(ev) => { const raw = ev.target.value; const nv = raw === '' ? null : Math.max(0, Math.floor(Number(raw))); if (nv !== p.complexity.rangeBoms) up({ complexity: { ...p.complexity, rangeBoms: Number.isFinite(nv as number) ? nv : null } }); done(); }} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); if (ev.key === 'Escape') done(); }} />
        ) : p.untracked?.includes('rangeBoms') && p.complexity.rangeBoms == null ? (
          <span className="na-pill" title="Range BOMs were not tracked for this record">N/A</span>
        ) : (
          <span>{p.complexity.rangeBoms ?? <span className="blank">—</span>}</span>
        ),
      );
    case 'weighted':
      return <WeightedCell row={row} />;
    case 'tier':
      return <td><TierBadge na={row.complexity.notTracked} tier={row.complexity.tier} tiers={L.config.tiers} showLabel incomplete /></td>;
    case 'notes':
      return <NotesCell p={p} />;
    case 'tags':
      return (
        <td className="tags-cell">
          {p.tagIds.map((t) => L.tagById.get(t)).filter(Boolean).map((t) => <TagChip key={t!.id} tag={t!} />)}
        </td>
      );
    case 'refresh':
      return (
        <td className="al-center">
          <Checkbox checked={p.isRefresh} onChange={(v) => up({ isRefresh: v })} label={`${p.bpNumber} is a refresh`} />
        </td>
      );
    case 'status':
      return <td><span className={cx('status-pill sm', p.status === 'completed' ? 'is-done' : row.overdue ? 'is-overdue' : 'is-active')}>{p.status === 'completed' ? 'Completed' : row.overdue ? 'Overdue' : 'Active'}</span></td>;
    case 'otdRaw':
    case 'otdAdj': {
      const v = col === 'otdRaw' ? row.onTimeRaw : row.onTimeAdjusted;
      return <td>{v == null ? <span className="blank">—</span> : <span className={cx('outcome', v ? 'good' : 'bad')}>{v ? (col === 'otdAdj' && row.viaException ? 'On time (exc.)' : 'On time') : 'Late'}</span>}</td>;
    }
    case 'exception':
      return <td>{p.deliveryException?.reason ?? <span className="blank">—</span>}</td>;
    case 'firstPass':
      return (
        <td>
          <Select
            variant="cell"
            label="First-pass accuracy"
            value={p.untracked?.includes('firstPass') ? 'na' : p.firstPass.status}
            onChange={(v) => (v === 'na' ? store.setTracked(p.id, 'firstPass', false) : store.setFirstPass(p.id, v === 'accurate' ? { status: 'accurate' } : { status: 'corrections' }))}
            options={[{ value: 'accurate', label: 'Accurate' }, { value: 'corrections', label: 'Corrections' }, { value: 'na', label: 'N/A', hint: 'Not tracked' }]}
          />
        </td>
      );
    case 'leadTime':
      return <td className="al-right">{row.leadTime ?? <span className="blank" title={row.leadTimeIssue === 'missingBaseline' ? 'Missing baseline date' : undefined}>—</span>}</td>;
    case 'original': {
      const o = p.originalId ? store.get(p.originalId) : undefined;
      return <td>{o ? <button type="button" className="link-btn" onClick={() => openProposal(o.id)}>{o.bpNumber} · {fmtDate(o.completedDate)}</button> : <span className="blank">—</span>}</td>;
    }
  }
}

function ScoreCell({ p, criterion }: { p: Proposal; criterion: Criterion }) {
  const pop = usePopover();
  const score = effectiveScore(criterion, p.complexity);
  const derived = (criterion.id === 'lineItems' && p.complexity.lineItemCount != null) || (criterion.id === 'commodity' && p.complexity.commodityGroupCount != null);
  const count = criterion.id === 'lineItems' ? p.complexity.lineItemCount : criterion.id === 'commodity' ? p.complexity.commodityGroupCount : undefined;
  const set = (s: Score | null) => {
    const c = structuredClone(p.complexity);
    c.scores[criterion.id] = s;
    if (criterion.id === 'lineItems') c.lineItemCount = null;
    if (criterion.id === 'commodity') c.commodityGroupCount = null;
    store.updateProposal(p.id, { complexity: c }, { undo: `Score ${p.bpNumber}` });
    if (p.status === 'completed') store.recalculateComplexity(p.id);
    pop.close();
  };
  const setCount = (raw: string) => {
    const c = structuredClone(p.complexity);
    const v = raw === '' ? null : Math.max(0, Math.floor(Number(raw)));
    if (criterion.id === 'lineItems') c.lineItemCount = v;
    else c.commodityGroupCount = v;
    const s = scoreFromCount(criterion, v);
    if (s) c.scores[criterion.id] = s;
    store.updateProposal(p.id, { complexity: c }, { undo: `Score ${p.bpNumber}` });
    if (p.status === 'completed') store.recalculateComplexity(p.id);
  };
  const na = !!p.untracked?.includes('complexity');
  return (
    <td className="al-center is-editable score-cell">
      {na ? (
        <button type="button" className="na-btn" onClick={pop.toggle} aria-label={`${criterion.name}: not tracked`} title="Complexity was not tracked for this record. Click to score it.">
          <span className="na-pill">N/A</span>
        </button>
      ) : (
        <button type="button" className={cx('score-chip', score == null && 'is-empty')} onClick={pop.toggle} aria-label={`${criterion.name}: ${score ?? 'not scored'}`} title={score ? `${criterion.definitions[score - 1]}${derived ? ` (from ${count} ${criterion.countLabel?.toLowerCase()})` : ''}` : 'Not scored'}>
          {score ?? '—'}
        </button>
      )}
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={360}>
        <div className="score-menu">
          <div className="score-menu-head">
            <b>{criterion.name}</b>
            <span className="muted">Weight {criterion.weight}%</span>
          </div>
          {count !== undefined && (
            <label className="count-field">
              <span>{criterion.countLabel} (sets the score)</span>
              <input type="number" min={0} defaultValue={count ?? ''} onBlur={(e) => setCount(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
            </label>
          )}
          {([1, 2, 3, 4, 5] as Score[]).map((s) => (
            <button key={s} type="button" className={cx('score-opt', score === s && 'is-on')} onClick={() => set(s)}>
              <span className="score-num">{s}</span>
              <span className="score-def">
                {criterion.definitions[s - 1]}
                {criterion.provisional?.includes(s) && <em className="prov"> Provisional</em>}
              </span>
            </button>
          ))}
          <button type="button" className="score-opt clear" onClick={() => set(null)}>
            <span className="score-num">—</span>
            <span className="score-def">Clear (not yet scored)</span>
          </button>
          {!na && (
            <button type="button" className="score-opt clear" onClick={() => { store.setTracked(p.id, 'complexity', false); pop.close(); }}>
              <span className="score-num na">N/A</span>
              <span className="score-def">Not tracked for this record (left out of complexity analytics)</span>
            </button>
          )}
        </div>
      </Popover>
    </td>
  );
}

function WeightedCell({ row }: { row: Row }) {
  const L = useLookups();
  const versions = useData((d) => d.scoringVersions);
  const pop = usePopover();
  const p = row.p;
  const cfg = row.complexity.basis === 'snapshot' ? versions.find((v) => v.version === row.complexity.configVersion) ?? L.config : L.config;
  const result = useMemo(() => (pop.open ? computeComplexity(p.complexity, cfg, L.catById.get(p.category)) : null), [pop.open, p.complexity, cfg, L.catById, p.category]);
  if (row.complexity.notTracked) return <td className="al-right"><span className="na-pill" title="Complexity was not tracked for this record">N/A</span></td>;
  return (
    <td className="al-right">
      <button type="button" className="weighted-btn" onClick={pop.toggle} aria-label="Show calculation breakdown">
        {row.complexity.final == null ? <span className="blank">—</span> : row.complexity.final.toFixed(2)}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={420} align="end">
        {result && (
          <div className="breakdown">
            <ComplexityResultBar result={result} config={cfg} />
            <table className="breakdown-table">
              <thead>
                <tr><th>Criterion</th><th className="num">Score</th><th className="num">Weight</th><th className="num">Points</th></tr>
              </thead>
              <tbody>
                {result.breakdown.map((b) => (
                  <tr key={b.criterion.id}>
                    <td>{b.criterion.short}</td>
                    <td className="num">{b.score ?? '—'}</td>
                    <td className="num">{b.criterion.weight}</td>
                    <td className="num">{b.contribution == null ? '—' : b.contribution.toFixed(2)}</td>
                  </tr>
                ))}
                <tr className="sum"><td colSpan={3}>Base</td><td className="num">{result.base?.toFixed(2) ?? '—'}</td></tr>
                <tr><td colSpan={3}>Range BOMs ({p.complexity.rangeBoms ?? 0}){!result.adjustmentApplies && ' — not applied'}</td><td className="num">+{result.adjustment}</td></tr>
                <tr className="sum"><td colSpan={3}>Final (cap {cfg.maxScore})</td><td className="num">{result.final?.toFixed(2) ?? '—'}</td></tr>
              </tbody>
            </table>
            <div className="muted small">
              Normalised score = (score − 1) ÷ 4 × weight · {row.complexity.basis === 'snapshot' ? `Frozen at completion under scoring v${row.complexity.configVersion}` : `Live under scoring v${L.config.version}`}
            </div>
          </div>
        )}
      </Popover>
    </td>
  );
}

function NotesCell({ p }: { p: Proposal }) {
  const pop = usePopover();
  const [text, setText] = useState('');
  const latest = [...p.notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at.localeCompare(a.at))[0];
  return (
    <td className="notes-cell is-editable">
      <button type="button" className="note-cell-btn" onClick={pop.toggle}>
        {latest ? <span className="note-text">{latest.text}</span> : <span className="blank">Add note</span>}
        {p.notes.length > 1 && <span className="note-count">{p.notes.length}</span>}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={380} align="end">
        <div className="notes-pop">
          <div className="notes-pop-list">
            {[...p.notes].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 4).map((n) => (
              <div key={n.id} className="note-mini">
                <div className="note-meta"><b>{n.author}</b> · {fmtDate(n.at.slice(0, 10), true)}</div>
                <p>{n.text}</p>
              </div>
            ))}
            {!p.notes.length && <p className="muted">No notes yet.</p>}
          </div>
          <textarea className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note…" autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) { store.addNote(p.id, text); setText(''); } }} />
          <div className="row-between">
            <button type="button" className="link-btn" onClick={() => { pop.close(); openProposal(p.id); }}>Open full history</button>
            <Button size="sm" variant="primary" disabled={!text.trim()} onClick={() => { store.addNote(p.id, text); setText(''); }}>Add note</Button>
          </div>
        </div>
      </Popover>
    </td>
  );
}

