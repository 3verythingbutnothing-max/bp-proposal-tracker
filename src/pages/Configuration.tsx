import { useEffect, useMemo, useState } from 'react';
import { buildRows, completedIn, firstPassStats, leadStats, monthlySeries, onTimeStats } from '../domain/analytics';
import { downloadText, toCSV } from '../domain/csv';
import { fmtDateTime, MONTHS_SHORT, todayISO } from '../domain/dates';
import { defaultScoringConfig } from '../domain/defaults';
import { evenShare, personGoal } from '../domain/lta';
import { emptyComplexity, validateScoringConfig } from '../domain/scoring';
import type { AppData, CategoryId, ComplexityConfig, ComplexityInputs, CriterionId, CustomColumn, Employee, Settings, Tag } from '../domain/types';
import { CRITERION_IDS } from '../domain/types';
import { useLookups } from '../state/hooks';
import { setLocalUser, store, useData, useLocalUser, useStore } from '../state/store';
import { navigate, toast, useUI } from '../state/ui';
import { ComplexityScorer } from '../ui/ComplexityScorer';
import { IconArchive, IconChevronDown, IconDownload, IconEdit, IconPlus, IconRefresh, IconSearch, IconTrash, IconUpload } from '../ui/icons';
import { ImportWizard } from '../ui/ImportWizard';
import { SlideIndicator, useSlideIndicator } from '../ui/slide';
import { Avatar, Button, CategoryChip, ColorPicker, Field, IconButton, Modal, Popover, Segmented, Select, Toggle, cx, usePopover } from '../ui/primitives';
import { EMPLOYEE_SWATCHES, TAG_SWATCHES } from '../ui/uiConstants';
import { CustomColumnModal, removeColumn, typeLabel, useColumnUsage } from '../ui/CustomColumns';

const SECTIONS = [
  { key: 'team', label: 'Team members' },
  { key: 'categories', label: 'Proposal categories' },
  { key: 'columns', label: 'Tracker columns' },
  { key: 'tags', label: 'Tags' },
  { key: 'scoring', label: 'Complexity scoring' },
  { key: 'analytics', label: 'Analytics settings' },
  { key: 'ltas', label: 'LTA settings' },
  { key: 'data', label: 'Data management' },
];

export function Configuration() {
  const route = useUI((s) => s.route);
  const section = route.query.get('section') ?? 'team';
  const navSlide = useSlideIndicator<HTMLElement>(section);
  return (
    <div className="page page-config">
      <div className="page-head">
        <h1>Configuration</h1>
      </div>
      <div className="config-layout">
        <nav ref={navSlide.ref} className="config-nav" aria-label="Configuration sections">
          <SlideIndicator box={navSlide.box} animate={navSlide.animate} className="config-thumb" />
          {SECTIONS.map((s) => (
            <a key={s.key} href={`#/config?section=${s.key}`} className={cx('config-link', section === s.key && 'is-active')} data-active={section === s.key} aria-current={section === s.key ? 'page' : undefined}>
              {s.label}
            </a>
          ))}
        </nav>
        <div className="config-body" key={section}>
          {section === 'team' && <TeamSection />}
          {section === 'categories' && <CategoriesSection />}
          {section === 'columns' && <ColumnsSection />}
          {section === 'tags' && <TagsSection />}
          {section === 'scoring' && <ScoringSection />}
          {section === 'analytics' && <AnalyticsSection />}
          {section === 'ltas' && <LtaSection />}
          {section === 'data' && <DataSection />}
        </div>
      </div>
    </div>
  );
}

/* ───────────── Team ───────────── */

function ColorButton({ color, onChange, swatches, label }: { color: string; onChange: (c: string) => void; swatches: string[]; label: string }) {
  const pop = usePopover();
  return (
    <>
      <button type="button" className="color-btn" style={{ background: color }} onClick={pop.toggle} aria-label={`${label} colour ${color}`} data-tip="Change colour" />
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={268}>
        <div className="pad-sm">
          <ColorPicker value={color} swatches={swatches} onChange={onChange} />
        </div>
      </Popover>
    </>
  );
}

function CommitInput({ value, onCommit, className, label, maxLength }: { value: string; onCommit: (v: string) => void; className?: string; label: string; maxLength?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={cx('input', className)}
      value={v}
      aria-label={label}
      maxLength={maxLength}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() && v.trim() !== value && onCommit(v.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function TeamSection() {
  const L = useLookups();
  const proposals = useData((d) => d.proposals);
  const [name, setName] = useState('');
  const [color, setColor] = useState(EMPLOYEE_SWATCHES[3]);
  const move = (id: string, dir: -1 | 1) => {
    const ids = L.employees.map((e) => e.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    store.reorderEmployees(ids);
  };
  const add = () => {
    const full = name.trim();
    if (!full) return;
    const display = full.split(/\s+/)[0];
    const initials = full.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || display.slice(0, 2).toUpperCase();
    store.addEmployee({ fullName: full, displayName: display, initials: initials.length === 1 ? display.slice(0, 2).toUpperCase() : initials, color });
    setName('');
    toast(`${display} added — a new bucket is on the Action Item Board`, { tone: 'success' });
  };
  return (
    <section className="config-section">
      <h2>Team members</h2>
      <div className="config-table">
        <div className="config-row config-row-head team-grid">
          <span>Order</span>
          <span>Colour</span>
          <span>Full name</span>
          <span>Display name</span>
          <span>Initials</span>
          <span className="num">Proposals</span>
          <span>Status</span>
        </div>
        {L.employees.map((e, i) => {
          const count = proposals.filter((p) => p.assigneeId === e.id || p.completedBy === e.id).length;
          const activeCount = proposals.filter((p) => p.assigneeId === e.id && p.status === 'active').length;
          return (
            <div key={e.id} className={cx('config-row team-grid', !e.active && 'is-archived')}>
              <span className="order-btns">
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(e.id, -1)} disabled={i === 0} aria-label={`Move ${e.displayName} up`}>↑</button>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(e.id, 1)} disabled={i === L.employees.length - 1} aria-label={`Move ${e.displayName} down`}>↓</button>
              </span>
              <span className="color-cell">
                <ColorButton color={e.color} swatches={EMPLOYEE_SWATCHES} label={e.displayName} onChange={(c) => store.updateEmployee(e.id, { color: c })} />
                <Avatar employee={e} size={30} />
              </span>
              <span className="cell-field">
                <span className="m-label" aria-hidden="true">Full name</span>
                <CommitInput value={e.fullName} label="Full name" onCommit={(v) => store.updateEmployee(e.id, { fullName: v })} />
              </span>
              <span className="cell-field">
                <span className="m-label" aria-hidden="true">Display name</span>
                <CommitInput value={e.displayName} label="Display name" onCommit={(v) => store.updateEmployee(e.id, { displayName: v })} />
              </span>
              <span className="cell-field">
                <span className="m-label" aria-hidden="true">Initials</span>
                <CommitInput value={e.initials} label="Initials" maxLength={3} className="input-narrow" onCommit={(v) => store.updateEmployee(e.id, { initials: v.toUpperCase() })} />
              </span>
              <span className="num">
                {count}
                <span className="m-label-inline"> proposal{count === 1 ? '' : 's'}</span>
              </span>
              <span>
                {e.active ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<IconArchive size={15} />}
                    onClick={() => {
                      if (activeCount) {
                        toast(`Reassign ${e.displayName}'s ${activeCount} active proposal${activeCount > 1 ? 's' : ''} before archiving`, { tone: 'error' });
                        return;
                      }
                      store.updateEmployee(e.id, { active: false });
                      toast(`${e.displayName} archived — historical analytics are kept`);
                    }}
                  >
                    Archive
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => store.updateEmployee(e.id, { active: true })}>
                    Restore
                  </Button>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <div className="add-row">
        <ColorButton color={color} swatches={EMPLOYEE_SWATCHES} label="New employee" onChange={setColor} />
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name of new team member" aria-label="New team member name" onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button variant="primary" icon={<IconPlus size={16} />} onClick={add} disabled={!name.trim()}>
          Add employee
        </Button>
      </div>
      <p className="muted small">Colours apply everywhere: board, avatars, every chart and legend. Archived employees keep their completed work in analytics.</p>
    </section>
  );
}

/* ───────────── Categories ───────────── */

function CategoriesSection() {
  const L = useLookups();
  return (
    <section className="config-section">
      <h2>Proposal categories</h2>
      <div className="cat-config">
        {L.categories.map((c) => (
          <div key={c.id} className="cat-card" style={{ ['--cat' as string]: c.color }}>
            <div className="cat-card-head">
              <ColorButton color={c.color} swatches={['#0B8F86', '#B87A14', '#4E5FD0', '#A8479F', '#2F6F9F', '#7A6A55', '#4F7C3A', '#B0482E']} label={c.name} onChange={(col) => store.updateCategory(c.id, { color: col })} />
              <CommitInput value={c.name} label="Category name" onCommit={(v) => store.updateCategory(c.id, { name: v })} />
            </div>
            <div className="cat-card-body">
              <Toggle checked={c.rangeBomsApply} onChange={(v) => store.updateCategory(c.id, { rangeBomsApply: v })} label="Range BOMs field and adjustment apply" />
              <Toggle checked={c.usesPlanningStart} onChange={(v) => store.updateCategory(c.id, { usesPlanningStart: v })} label="Planning Start Date field" />
              <label className="inline-field">
                <span>Lead-time baseline</span>
                <Select size="sm" label="Lead-time baseline" value={c.leadTimeBaseline} onChange={(v) => store.updateCategory(c.id, { leadTimeBaseline: v })} options={[{ value: 'kickoff', label: 'Kickoff date' }, { value: 'planningStart', label: 'Planning start date' }]} />
              </label>
              <div className="crit-checks">
                <span className="field-label">Scoring criteria</span>
                {L.config.criteria.map((cr) => (
                  <label key={cr.id} className="check-line">
                    <input
                      type="checkbox"
                      checked={c.criteria.includes(cr.id)}
                      onChange={(e) => {
                        const next = e.target.checked ? [...c.criteria, cr.id] : c.criteria.filter((x) => x !== cr.id);
                        if (!next.length) return toast('At least one criterion is required', { tone: 'error' });
                        store.updateCategory(c.id, { criteria: CRITERION_IDS.filter((id) => next.includes(id)) });
                      }}
                    />
                    {cr.short} <span className="muted">({cr.weight}%)</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
      <p className="muted small">Removing a criterion from a category makes that category score out of fewer points; completed proposals keep their frozen scores until recalculated.</p>
    </section>
  );
}

/* ───────────── Tags ───────────── */

function TagsSection() {
  const L = useLookups();
  const proposals = useData((d) => d.proposals);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [color, setColor] = useState(TAG_SWATCHES[0]);
  const [showArchived, setShowArchived] = useState(false);
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of proposals) for (const t of p.tagIds) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  }, [proposals]);
  const list = L.tags.filter((t) => (showArchived || !t.archived) && t.name.toLowerCase().includes(q.toLowerCase()));
  const move = (t: Tag, dir: -1 | 1) => {
    const ids = L.tags.map((x) => x.id);
    const i = ids.indexOf(t.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    store.reorderTags(ids);
  };
  const add = () => {
    if (!name.trim()) return;
    if (L.tags.some((t) => t.name.toLowerCase() === name.trim().toLowerCase())) return toast('A tag with that name exists', { tone: 'error' });
    store.addTag(name, color);
    setName('');
  };
  return (
    <section className="config-section">
      <h2>Tags</h2>
      <div className="filter-bar filter-bar-flat">
        <div className="search-box">
          <IconSearch size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tags" aria-label="Search tags" />
        </div>
        <Toggle checked={showArchived} onChange={setShowArchived} label="Show archived" />
      </div>
      <div className="config-table">
        <div className="config-row config-row-head tag-grid">
          <span>Order</span>
          <span>Colour</span>
          <span>Name</span>
          <span className="num">Used on</span>
          <span>Behaviour</span>
          <span />
        </div>
        {list.map((t) => (
          <div key={t.id} className={cx('config-row tag-grid', t.archived && 'is-archived')}>
            <span className="order-btns">
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(t, -1)} aria-label={`Move ${t.name} up`} disabled={!!q}>↑</button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(t, 1)} aria-label={`Move ${t.name} down`} disabled={!!q}>↓</button>
            </span>
            <ColorButton color={t.color} swatches={TAG_SWATCHES} label={t.name} onChange={(c) => store.updateTag(t.id, { color: c })} />
            <CommitInput value={t.name} label="Tag name" onCommit={(v) => store.updateTag(t.id, { name: v })} />
            <span className="num">
              {usage.get(t.id) ?? 0}
              <span className="m-label-inline"> use{(usage.get(t.id) ?? 0) === 1 ? '' : 's'}</span>
            </span>
            <span className="muted small">{t.system === 'refresh' ? 'Synced with the refresh designation' : 'Label'}</span>
            <span>
              {t.system ? null : t.archived ? (
                <Button size="sm" variant="ghost" onClick={() => store.updateTag(t.id, { archived: false })}>Restore</Button>
              ) : (
                <Button size="sm" variant="ghost" icon={<IconArchive size={15} />} onClick={() => { store.updateTag(t.id, { archived: true }); toast(`${t.name} archived — existing proposals keep it`); }}>Archive</Button>
              )}
            </span>
          </div>
        ))}
      </div>
      <div className="add-row">
        <ColorButton color={color} swatches={TAG_SWATCHES} label="New tag" onChange={setColor} />
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="New tag name" aria-label="New tag name" onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button variant="primary" icon={<IconPlus size={16} />} onClick={add} disabled={!name.trim()}>Add tag</Button>
      </div>
    </section>
  );
}

/* ───────────── Tracker columns ───────────── */

function ColumnsSection() {
  const L = useLookups();
  const cols = useData((d) => d.settings.customColumns);
  const usage = useColumnUsage();
  const [modal, setModal] = useState<{ column: CustomColumn | null } | null>(null);
  return (
    <section className="config-section">
      <div className="section-row">
        <h2>Tracker columns</h2>
        <Button variant="primary" icon={<IconPlus size={16} />} onClick={() => setModal({ column: null })}>
          Add column
        </Button>
      </div>
      <p className="muted">
        Add your own columns to the Proposal Tracker: text, numbers, dates, dropdowns or checkboxes. Custom columns are shared with everyone and can be edited
        right in the table. To hide a standard column just for yourself, use the <b>Columns</b> button on the tracker.
      </p>
      <div className="config-table">
        <div className="config-row config-row-head col-grid">
          <span>Order</span>
          <span>Name</span>
          <span>Type</span>
          <span>Shown on</span>
          <span className="num">Filled</span>
          <span />
        </div>
        {cols.map((c, i) => (
          <div key={c.id} className="config-row col-grid">
            <span className="order-btns">
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => store.moveCustomColumn(c.id, -1)} aria-label={`Move ${c.name} left`} disabled={i === 0}>↑</button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => store.moveCustomColumn(c.id, 1)} aria-label={`Move ${c.name} right`} disabled={i === cols.length - 1}>↓</button>
            </span>
            <span className="strong">
              {c.name}
              {c.type === 'select' && <span className="muted small"> · {c.options.length} choice{c.options.length === 1 ? '' : 's'}</span>}
            </span>
            <span><span className="opt-type">{typeLabel(c.type)}</span></span>
            <span className="col-cats">
              {c.categories.length ? c.categories.map((id) => <CategoryChip key={id} category={L.catById.get(id)} compact />) : <span className="muted small">All categories</span>}
            </span>
            <span className="num">
              {usage.get(c.id) ?? 0}
              <span className="m-label-inline"> filled</span>
            </span>
            <span className="col-actions">
              <Button size="sm" variant="ghost" icon={<IconEdit size={15} />} onClick={() => setModal({ column: c })}>Edit</Button>
              <IconButton className="icon-btn-sm" label={`Remove ${c.name}`} onClick={() => removeColumn(c)}>
                <IconTrash size={15} />
              </IconButton>
            </span>
          </div>
        ))}
        {!cols.length && <div className="config-empty">No custom columns yet. Add one to track anything the standard columns don’t cover.</div>}
      </div>
      <CustomColumnModal open={!!modal} column={modal?.column} onClose={() => setModal(null)} />
    </section>
  );
}

/* ───────────── Scoring ───────────── */

function ScoringSection() {
  const L = useLookups();
  const versions = useData((d) => d.scoringVersions);
  const proposals = useData((d) => d.proposals);
  const [draft, setDraft] = useState<ComplexityConfig>(() => structuredClone(L.config));
  const [note, setNote] = useState('');
  const [calc, setCalc] = useState<ComplexityInputs>(() => {
    const c = emptyComplexity();
    c.scores = { lineItems: 3, commodity: 4, supplier: 2, obsolescence: 3, otherEng: 2 };
    c.rangeBoms = 4;
    return c;
  });
  const [calcCat, setCalcCat] = useState<CategoryId>('spares');
  const [confirmRecalc, setConfirmRecalc] = useState(false);
  const [openCrit, setOpenCrit] = useState<CriterionId | null>('lineItems');
  const issues = useMemo(() => validateScoringConfig(draft), [draft]);
  const dirty = JSON.stringify({ ...draft, version: 0, createdAt: '', note: '' }) !== JSON.stringify({ ...L.config, version: 0, createdAt: '', note: '' });
  const total = draft.criteria.reduce((s, c) => s + (Number(c.weight) || 0), 0);
  const stale = proposals.filter((p) => p.status === 'completed' && p.complexitySnapshot && p.complexitySnapshot.configVersion !== L.config.version).length;

  const upCrit = (id: CriterionId, patch: Partial<ComplexityConfig['criteria'][number]>) => setDraft((d) => ({ ...d, criteria: d.criteria.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  const activate = () => {
    const r = store.activateScoring(draft, note);
    if (!r.ok) return toast('Configuration has validation errors', { tone: 'error' });
    setNote('');
    toast(`Scoring v${r.version} is now active. Active proposals use it immediately; completed proposals keep their frozen scores.`, { tone: 'success' });
  };
  useEffect(() => {
    if (!dirty) setDraft(structuredClone(L.config));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.config.version]);

  return (
    <section className="config-section">
      <div className="section-row">
        <h2>Complexity scoring</h2>
        <span className="version-pill">Active: v{L.config.version}</span>
      </div>

      <div className="grid-2-1 align-start">
        <div className="stack-lg">
          <div className={cx('weight-bar', Math.abs(total - 100) > 1e-9 && 'is-bad')}>
            {draft.criteria.map((c, i) => (
              <span key={c.id} style={{ flexGrow: Math.max(0.5, c.weight), background: ['#1F3F66', '#4F78A8', '#9DB6D4', '#2E6B5A', '#86B3A0'][i] }} title={`${c.short}: ${c.weight}`}>
                {c.weight >= 8 ? (
                  <>
                    <span className="w-name">{c.short} </span>
                    {c.weight}
                  </>
                ) : (
                  ''
                )}
              </span>
            ))}
            <b className="weight-total">{Math.round(total * 100) / 100} / 100</b>
          </div>

          {draft.criteria.map((c) => (
            <div key={c.id} className={cx('crit-editor', openCrit === c.id && 'is-open')}>
              <button type="button" className="crit-editor-head" aria-expanded={openCrit === c.id} onClick={() => setOpenCrit((o) => (o === c.id ? null : c.id))}>
                <IconChevronDown size={18} className={cx('chev', openCrit === c.id && 'is-open')} />
                <span className="crit-editor-name">{c.name}</span>
                <span className="crit-editor-weight">{c.weight}%</span>
              </button>
              {openCrit === c.id && (
                <div className="crit-editor-body">
                  <div className="form-grid">
                    <Field label="Criterion name">
                      <input className="input" value={c.name} onChange={(e) => upCrit(c.id, { name: e.target.value })} />
                    </Field>
                    <Field label="Weight (points of 100)">
                      <input className="input" type="number" min={0} max={100} step={1} value={c.weight} onChange={(e) => upCrit(c.id, { weight: Number(e.target.value) })} />
                    </Field>
                    <Field label="Description" span={2}>
                      <input className="input" value={c.description} onChange={(e) => upCrit(c.id, { description: e.target.value })} />
                    </Field>
                  </div>
                  <table className="def-table">
                    <thead>
                      <tr>
                        <th>Score</th>
                        {c.thresholds && <th>From</th>}
                        {c.thresholds && <th>To</th>}
                        <th>Definition</th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.definitions.map((d, i) => (
                        <tr key={i}>
                          <td className="score-num-cell">
                            {i + 1}
                            {c.provisional?.includes((i + 1) as 1) && <span className="prov" title="Provisional definition">P</span>}
                          </td>
                          {c.thresholds && (
                            <>
                              <td>
                                <input className="input input-sm input-narrow" type="number" min={0} value={c.thresholds[i].min} onChange={(e) => { const t = structuredClone(c.thresholds!); t[i].min = Number(e.target.value); upCrit(c.id, { thresholds: t }); }} aria-label={`Score ${i + 1} from`} />
                              </td>
                              <td>
                                <input className="input input-sm input-narrow" type="number" min={0} value={c.thresholds[i].max ?? ''} placeholder="∞" onChange={(e) => { const t = structuredClone(c.thresholds!); t[i].max = e.target.value === '' ? null : Number(e.target.value); upCrit(c.id, { thresholds: t }); }} aria-label={`Score ${i + 1} to`} />
                              </td>
                            </>
                          )}
                          <td>
                            <input className="input input-sm" value={d} onChange={(e) => { const defs = [...c.definitions] as typeof c.definitions; defs[i] = e.target.value; upCrit(c.id, { definitions: defs }); }} aria-label={`Score ${i + 1} definition`} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {c.provisional?.length ? (
                    <label className="check-line">
                      <input type="checkbox" checked={false} onChange={() => upCrit(c.id, { provisional: [] })} /> Mark provisional definitions ({c.provisional.join(', ')}) as confirmed
                    </label>
                  ) : null}
                </div>
              )}
            </div>
          ))}

          <div className="grid-2 align-start">
            <div className="sub-panel">
              <h3>Range BOM adjustment</h3>
              <table className="def-table">
                <thead>
                  <tr><th>From</th><th>To</th><th>Points</th><th /></tr>
                </thead>
                <tbody>
                  {draft.rangeBomRules.map((r, i) => (
                    <tr key={i}>
                      <td><input className="input input-sm input-narrow" type="number" min={0} value={r.min} onChange={(e) => setDraft((d) => ({ ...d, rangeBomRules: d.rangeBomRules.map((x, j) => (j === i ? { ...x, min: Number(e.target.value) } : x)) }))} aria-label="Range BOMs from" /></td>
                      <td><input className="input input-sm input-narrow" type="number" min={0} value={r.max ?? ''} placeholder="∞" onChange={(e) => setDraft((d) => ({ ...d, rangeBomRules: d.rangeBomRules.map((x, j) => (j === i ? { ...x, max: e.target.value === '' ? null : Number(e.target.value) } : x)) }))} aria-label="Range BOMs to" /></td>
                      <td><input className="input input-sm input-narrow" type="number" min={0} value={r.points} onChange={(e) => setDraft((d) => ({ ...d, rangeBomRules: d.rangeBomRules.map((x, j) => (j === i ? { ...x, points: Number(e.target.value), provisional: false } : x)) }))} aria-label="Points" />{r.provisional && <span className="prov" title="Provisional — final rule not established">P</span>}</td>
                      <td><button type="button" className="icon-btn icon-btn-sm" aria-label="Remove rule" onClick={() => setDraft((d) => ({ ...d, rangeBomRules: d.rangeBomRules.filter((_, j) => j !== i) }))}><IconTrash size={15} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" className="link-btn" onClick={() => setDraft((d) => { const last = d.rangeBomRules[d.rangeBomRules.length - 1]; const start = last ? (last.max ?? last.min) + 1 : 0; return { ...d, rangeBomRules: [...d.rangeBomRules.map((r, i, a) => (i === a.length - 1 && r.max == null ? { ...r, max: r.min } : r)), { min: start, max: null, points: last?.points ?? 0 }] }; })}>
                Add rule
              </button>
            </div>
            <div className="sub-panel">
              <h3>Tiers</h3>
              <table className="def-table">
                <thead>
                  <tr><th>Tier</th><th>Label</th><th>From</th><th>To</th><th /></tr>
                </thead>
                <tbody>
                  {draft.tiers.map((t, i) => (
                    <tr key={t.code}>
                      <td><span className="tier" style={{ ['--tier' as string]: t.color }}><span className="tier-code">{t.code}</span></span></td>
                      <td><input className="input input-sm" value={t.label} onChange={(e) => setDraft((d) => ({ ...d, tiers: d.tiers.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) }))} aria-label={`${t.code} label`} /></td>
                      <td><input className="input input-sm input-narrow" type="number" value={t.min} onChange={(e) => setDraft((d) => ({ ...d, tiers: d.tiers.map((x, j) => (j === i ? { ...x, min: Number(e.target.value) } : x)) }))} aria-label={`${t.code} from`} /></td>
                      <td><input className="input input-sm input-narrow" type="number" value={t.max} onChange={(e) => setDraft((d) => ({ ...d, tiers: d.tiers.map((x, j) => (j === i ? { ...x, max: Number(e.target.value) } : x)) }))} aria-label={`${t.code} to`} /></td>
                      <td><ColorButton color={t.color} swatches={['#1F7A4D', '#5E9E34', '#C98E0E', '#DD6A1F', '#C42B2B', '#2F6F9F', '#7B4FB0', '#5D6672']} label={t.code} onChange={(c) => setDraft((d) => ({ ...d, tiers: d.tiers.map((x, j) => (j === i ? { ...x, color: c } : x)) }))} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="sub-panel">
            <h3>Calculation</h3>
            <div className="form-grid form-grid-3">
              <Field label="Rounding for tier classification">
                <Select label="Rounding for tier classification" value={draft.rounding} onChange={(v) => setDraft((d) => ({ ...d, rounding: v }))} options={[{ value: 'nearest', label: 'Nearest integer' }, { value: 'floor', label: 'Round down' }, { value: 'ceil', label: 'Round up' }] as { value: ComplexityConfig['rounding']; label: string }[]} />
              </Field>
              <Field label="Maximum score">
                <input className="input" type="number" min={1} value={draft.maxScore} onChange={(e) => setDraft((d) => ({ ...d, maxScore: Number(e.target.value) }))} />
              </Field>
              <Field label="Cap final score">
                <Toggle checked={draft.capAtMax} onChange={(v) => setDraft((d) => ({ ...d, capAtMax: v }))} label={draft.capAtMax ? `Capped at ${draft.maxScore}` : 'Not capped'} />
              </Field>
            </div>
            <p className="muted small">Normalised criterion score = (score − 1) ÷ 4 × weight. Final = base + Range BOM points. The unrounded score is retained; rounding only selects the tier.</p>
          </div>
        </div>

        <aside className="stack-lg sticky-aside">
          <div className="sub-panel activate-panel">
            <h3>{dirty ? 'Unsaved changes' : 'Up to date'}</h3>
            {issues.length > 0 ? (
              <ul className="issue-list">
                {issues.map((i) => (
                  <li key={i.path + i.message}>{i.message}</li>
                ))}
              </ul>
            ) : (
              <p className="muted small">{dirty ? 'Configuration is valid.' : `Matches active version ${L.config.version}.`}</p>
            )}
            <Field label="Version note">
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Confirmed 8+ Range BOM rule" disabled={!dirty} />
            </Field>
            <div className="btn-row">
              <Button variant="primary" disabled={!dirty || issues.length > 0} onClick={activate}>
                Activate as v{L.config.version + 1}
              </Button>
              <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(structuredClone(L.config))}>
                Discard
              </Button>
            </div>
            <button type="button" className="link-btn" onClick={() => { setDraft({ ...defaultScoringConfig(new Date().toISOString()), version: L.config.version }); toast('Original demonstration configuration loaded as a draft — activate to apply'); }}>
              Restore original demonstration configuration
            </button>
          </div>

          <div className="sub-panel">
            <div className="section-row">
              <h3>Live calculator</h3>
              <Select size="sm" label="Calculator category" value={calcCat} onChange={setCalcCat} options={L.categories.map((c) => ({ value: c.id, label: c.name, color: c.color }))} />
            </div>
            <p className="muted small">Uses the draft above.</p>
            <ComplexityScorer inputs={calc} onChange={setCalc} config={draft} category={L.catById.get(calcCat)} />
          </div>

          <div className="sub-panel">
            <h3>Version history</h3>
            <ol className="version-list">
              {[...versions].sort((a, b) => b.version - a.version).map((v) => (
                <li key={v.version} className={cx(v.version === L.config.version && 'is-active')}>
                  <span className="version-pill">v{v.version}</span>
                  <span className="version-note">{v.note}</span>
                  <span className="muted small">{fmtDateTime(v.createdAt)}</span>
                  <button type="button" className="link-btn" onClick={() => { setDraft({ ...structuredClone(v), version: L.config.version }); toast(`v${v.version} loaded as a draft`); }}>
                    Load as draft
                  </button>
                </li>
              ))}
            </ol>
            <div className="recalc-box">
              <b>{stale}</b> completed proposal{stale === 1 ? '' : 's'} scored under an earlier version.
              <Button size="sm" icon={<IconRefresh size={15} />} disabled={!stale} onClick={() => setConfirmRecalc(true)}>
                Recalculate with v{L.config.version}
              </Button>
            </div>
          </div>
        </aside>
      </div>
      <Modal
        open={confirmRecalc}
        onClose={() => setConfirmRecalc(false)}
        title={`Recalculate ${stale} completed proposals?`}
        width={500}
        footer={
          <>
            <Button onClick={() => setConfirmRecalc(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => { const n = store.recalculateAllCompleted(); setConfirmRecalc(false); toast(`${n} completed proposals recalculated under v${L.config.version}`, { tone: 'success', action: { label: 'Undo', run: () => store.undo() } }); }}>
              Recalculate
            </Button>
          </>
        }
      >
        <p className="prose">Historical complexity scores, tiers and complexity analytics for these proposals will change to scoring v{L.config.version}. Each change is recorded in the proposal’s activity history and can be undone now.</p>
      </Modal>
    </section>
  );
}

/* ───────────── Analytics settings ───────────── */

function LtaSection() {
  const settings = useData((d) => d.settings);
  const agreements = useData((d) => d.agreements);
  const [goal, setGoal] = useState(String(settings.ltaGoal));
  useEffect(() => setGoal(String(settings.ltaGoal)), [settings.ltaGoal]);
  const samples = agreements.filter((a) => a.source === 'seed').length;
  const commitGoal = () => {
    const n = Math.round(Number(goal));
    if (Number.isFinite(n) && n >= 1 && n <= 999) {
      if (n !== settings.ltaGoal) {
        store.updateSettings({ ltaGoal: n });
        toast(`Yearly LTA goal set to ${n}`, { tone: 'success' });
      }
    } else setGoal(String(settings.ltaGoal));
  };
  const windows = [30, 60, 90, 180];
  const L = useLookups();
  const share = evenShare(settings.ltaGoal, L.employees);
  const individualTotal = L.activeEmployees.reduce((n, e) => n + personGoal(settings, L.employees, e.id), 0);
  return (
    <section className="config-section">
      <h2>LTA settings</h2>
      <div className="settings-list">
        <SettingRow title="Yearly goal" hint="Long-term agreements the group aims to make each calendar year. LTAs with “Counts toward our goal” unchecked are left out. Shown on the LTAs page and in Analytics.">
          <div className="goal-input">
            <input type="number" className="input" min={1} max={999} value={goal} aria-label="Yearly LTA goal" onChange={(e) => setGoal(e.target.value)} onBlur={commitGoal} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
            <span className="muted">LTAs per year</span>
          </div>
        </SettingRow>
        <SettingRow title="Individual goals" hint="Each teammate’s own goal for the year, shown in Analytics when you switch to Individual goal. Leave one empty for an even share of the yearly goal.">
          <div className="person-goals">
            {L.activeEmployees.map((e) => (
              <PersonGoalInput key={e.id} employee={e} share={share} value={settings.ltaPersonGoals?.[e.id]} />
            ))}
            <span className="muted small">
              Adds up to {individualTotal}, {individualTotal === settings.ltaGoal ? 'the same as' : individualTotal > settings.ltaGoal ? `${individualTotal - settings.ltaGoal} more than` : `${settings.ltaGoal - individualTotal} less than`} the yearly goal.
            </span>
          </div>
        </SettingRow>
        <SettingRow title="Expiring soon" hint="An LTA ending within this window is flagged as expiring soon.">
          <Segmented
            label="Expiring soon window"
            value={String(settings.ltaExpiringDays)}
            onChange={(v) => store.updateSettings({ ltaExpiringDays: Number(v) })}
            options={[...new Set([...windows, settings.ltaExpiringDays])].sort((a, b) => a - b).map((d) => ({ value: String(d), label: `${d} days` }))}
          />
        </SettingRow>
        <SettingRow title="Sample LTAs" hint="Fictional agreements included to show how LTAs look. Remove them before recording real ones; your own LTAs are kept.">
          {samples ? (
            <Button
              icon={<IconTrash size={16} />}
              onClick={() => {
                const gone = store.removeSampleAgreements();
                toast(`Removed ${gone.length} sample LTAs`, { action: { label: 'Undo', run: () => store.restoreAgreements(gone) } });
              }}
            >
              Remove {samples} sample LTAs
            </Button>
          ) : (
            <span className="muted">No sample LTAs</span>
          )}
        </SettingRow>
      </div>
    </section>
  );
}

function PersonGoalInput({ employee, share, value }: { employee: Employee; share: number; value: number | undefined }) {
  const saved = value == null ? '' : String(value);
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const commit = () => {
    const n = Math.round(Number(text));
    const valid = text.trim() !== '' && Number.isFinite(n) && n >= 1 && n <= 999;
    if (text.trim() !== '' && !valid) return setText(saved);
    if ((valid ? n : undefined) === value) return;
    const goals = { ...store.data.settings.ltaPersonGoals };
    if (valid) goals[employee.id] = n;
    else delete goals[employee.id];
    store.updateSettings({ ltaPersonGoals: goals });
    toast(valid ? `${employee.displayName}’s LTA goal set to ${n}` : `${employee.displayName} is back to an even share`, { tone: 'success' });
  };
  return (
    <label className="person-goal">
      <Avatar employee={employee} size={26} />
      <span>{employee.displayName}</span>
      <input type="number" className="input" min={1} max={999} value={text} placeholder={String(share)} aria-label={`${employee.displayName}: LTA goal for the year`} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </label>
  );
}

function AnalyticsSection() {
  const settings = useData((d) => d.settings);
  const localUser = useLocalUser();
  const L = useLookups();
  const [hol, setHol] = useState('');
  const up = (p: Partial<Settings>) => store.updateSettings(p);
  return (
    <section className="config-section">
      <h2>Analytics settings</h2>
      <div className="settings-list">
        <SettingRow title="Lead-time unit" hint="Business days count Monday–Friday, excluding the holidays below.">
          <Segmented label="Lead-time unit" value={settings.leadTimeUnit} onChange={(v) => up({ leadTimeUnit: v })} options={[{ value: 'calendar', label: 'Calendar days' }, { value: 'business', label: 'Business days' }]} />
        </SettingRow>
        <SettingRow title="Holidays" hint="Excluded from business-day lead times.">
          <div className="holiday-list">
            {settings.holidays.map((h) => (
              <span key={h} className="tag">
                {h}
                <button type="button" className="tag-x" onClick={() => up({ holidays: settings.holidays.filter((x) => x !== h) })} aria-label={`Remove ${h}`}>×</button>
              </span>
            ))}
            <input type="date" className="input input-sm" value={hol} onChange={(e) => setHol(e.target.value)} aria-label="Holiday date" />
            <Button size="sm" disabled={!hol || settings.holidays.includes(hol)} onClick={() => { up({ holidays: [...settings.holidays, hol].sort() }); setHol(''); }}>Add</Button>
          </div>
        </SettingRow>
        <SettingRow title="Lead-time baseline" hint="Per category; edit in Proposal categories.">
          <div className="baseline-list">
            {L.categories.map((c) => (
              <span key={c.id}><b>{c.name}</b>: {c.leadTimeBaseline === 'planningStart' ? 'Planning start → completion' : 'Kickoff → completion'}</span>
            ))}
            <button type="button" className="link-btn" onClick={() => navigate('config', { section: 'categories' })}>Edit</button>
          </div>
        </SettingRow>
        <SettingRow title="Default reporting period" hint="Used when Analytics first opens in a session.">
          <Segmented label="Default period" value={settings.defaultPeriod} onChange={(v) => up({ defaultPeriod: v })} options={[{ value: 'month', label: 'Current month' }, { value: 'ytd', label: 'Year to date' }]} />
        </SettingRow>
        <SettingRow title="Refresh inclusion default" hint="Originals and refreshes count as separate work events by default.">
          <Segmented label="Refresh default" value={settings.refreshDefault} onChange={(v) => up({ refreshDefault: v })} options={[{ value: 'all', label: 'All' }, { value: 'original', label: 'Originals only' }, { value: 'refresh', label: 'Refreshes only' }]} />
        </SettingRow>
        <SettingRow title="On-time delivery exceptions" hint="When on, a documented exception counts a late proposal as on time in the adjusted KPI. Raw status is always kept.">
          <Toggle checked={settings.exceptionsAdjustOnTime} onChange={(v) => up({ exceptionsAdjustOnTime: v })} label={settings.exceptionsAdjustOnTime ? 'Exceptions adjust on-time delivery' : 'Exceptions recorded only'} />
        </SettingRow>
        <SettingRow title="First-pass accuracy default" hint="Applied to newly created proposals.">
          <Segmented label="First-pass default" value={settings.defaultFirstPass} onChange={(v) => up({ defaultFirstPass: v })} options={[{ value: 'accurate', label: 'First-pass accurate' }, { value: 'corrections', label: 'Corrections required' }]} />
        </SettingRow>
        <SettingRow title="Reporting year" hint="Calendar year (January–December). A fiscal-year offset is a future option.">
          <span className="muted">January – December</span>
        </SettingRow>
        <SettingRow title="Your name (this browser)" hint="Shown on notes and activity you add from this browser. Each person sets their own. Not a login.">
          <CommitInput value={localUser || settings.simulatedUser} label="Your name" onCommit={(v) => setLocalUser(v)} />
        </SettingRow>
      </div>
    </section>
  );
}

function SettingRow({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-title">{title}</div>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

/* ───────────── Data management ───────────── */

function DataSection() {
  const L = useLookups();
  const data = useData((d) => d);
  const storageLabel = useStore((s) => s.storageLabel);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [restore, setRestore] = useState<AppData | null>(null);
  const [restoreErr, setRestoreErr] = useState('');
  const bySource = { seed: 0, user: 0, import: 0 } as Record<'seed' | 'user' | 'import', number>;
  for (const p of data.proposals) bySource[p.source]++;
  const edited = data.proposals.filter((p) => p.source === 'seed' && p.activity.some((a) => a.at > data.meta.seededAt)).length;

  const exportAll = () => {
    const head = ['Internal ID', 'B&P Number', 'Proposal Category', 'Assigned To', 'Status', 'Kickoff Date', 'Planning Start Date', 'Due Date', 'Date Completed', 'Completed By', 'Part Number', 'Line Items', 'Line Item Score', 'Commodity Groups', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Range BOMs', 'Tags', 'Refresh', 'Original Internal ID', 'First Pass', 'Correction Reason', 'Delivery Exception', 'Source', 'Notes'];
    const rows = data.proposals.map((p) => [
      p.id, p.bpNumber, L.catById.get(p.category)?.name, L.empById.get(p.assigneeId)?.displayName, p.status, p.kickoffDate, p.planningStartDate, p.dueDate, p.completedDate,
      p.completedBy ? L.empById.get(p.completedBy)?.displayName : '', p.partNumber, p.complexity.lineItemCount, p.complexity.scores.lineItems, p.complexity.commodityGroupCount,
      p.complexity.scores.commodity, p.complexity.scores.supplier, p.complexity.scores.obsolescence, p.complexity.scores.otherEng, p.complexity.rangeBoms,
      p.tagIds.map((t) => L.tagById.get(t)?.name).join('; '), p.isRefresh ? 'Yes' : 'No', p.originalId, p.firstPass.status, p.firstPass.reason, p.deliveryException?.reason, p.source,
      p.notes.map((n) => `[${n.at.slice(0, 10)} ${n.author}] ${n.text}`).join(' | '),
    ]);
    downloadText(`bp-tracker-all-proposals-${todayISO()}.csv`, toCSV([head, ...rows]));
  };

  const exportSummary = () => {
    const today = todayISO();
    const year = Number(today.slice(0, 4));
    const rows = buildRows(data.proposals, { config: L.config, categories: L.categories, employees: L.employees, settings: data.settings, today });
    const out: (string | number | null)[][] = [['Year', 'Month', 'Scope', 'Incoming', 'Completed', 'On-time %', 'First-pass %', 'Avg lead time', 'Refreshes', 'Avg complexity']];
    const scopes: { label: string; employeeIds: string[]; categoryIds: CategoryId[] }[] = [
      { label: 'Team', employeeIds: [], categoryIds: [] },
      ...L.employees.map((e) => ({ label: e.displayName, employeeIds: [e.id], categoryIds: [] as CategoryId[] })),
      ...L.categories.map((c) => ({ label: c.name, employeeIds: [], categoryIds: [c.id] })),
    ];
    for (const s of scopes) {
      const dims = { employeeIds: s.employeeIds, categoryIds: s.categoryIds, tiers: [], refresh: 'all' as const };
      const series = (m: Parameters<typeof monthlySeries>[3]) => monthlySeries(rows, year, dims, m, today);
      const inc = series('incoming'), comp = series('completed'), ot = series('onTime'), fp = series('firstPass'), lt = series('leadTime'), rf = series('refreshes'), cx2 = series('complexity');
      for (let i = 0; i < 12; i++) {
        if (inc[i].future) continue;
        const pc = (v: number | null) => (v == null ? '' : Math.round(v * 1000) / 10);
        out.push([year, MONTHS_SHORT[i], s.label, inc[i].value, comp[i].value, pc(ot[i].value), pc(fp[i].value), lt[i].value == null ? '' : Math.round(lt[i].value! * 10) / 10, rf[i].value, cx2[i].value == null ? '' : Math.round(cx2[i].value! * 10) / 10]);
      }
      const ytd = completedIn(rows, { ...dims, start: `${year}-01-01`, end: today });
      out.push([year, 'YTD', s.label, '', ytd.length, onTimeStats(ytd).rate == null ? '' : Math.round(onTimeStats(ytd).rate! * 1000) / 10, firstPassStats(ytd).rate == null ? '' : Math.round(firstPassStats(ytd).rate! * 1000) / 10, leadStats(ytd).avg == null ? '' : Math.round(leadStats(ytd).avg! * 10) / 10, ytd.filter((r) => r.p.isRefresh).length, '']);
    }
    downloadText(`bp-tracker-analytics-summary-${year}.csv`, toCSV(out));
  };

  const shared = useStore((st) => st.live !== 'local');
  const backup = () => downloadText(`bp-tracker-backup-${todayISO()}.json`, JSON.stringify({ app: 'B&P Proposal Tracker', exportedAt: new Date().toISOString(), data }, null, 2), 'application/json');

  const onRestoreFile = async (f?: File) => {
    setRestoreErr('');
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      const d = (parsed.data ?? parsed) as AppData;
      const ok = Array.isArray(d.proposals) && Array.isArray(d.employees) && Array.isArray(d.categories) && Array.isArray(d.tags) && Array.isArray(d.scoringVersions) && d.settings && d.meta;
      if (!ok) throw new Error('shape');
      const invalid = validateScoringConfig(d.scoringVersions.reduce((a, b) => (b.version > a.version ? b : a)));
      if (invalid.length) throw new Error('scoring');
      setRestore(d);
    } catch {
      setRestoreErr('That file is not a valid B&P Proposal Tracker backup.');
    }
  };

  return (
    <section className="config-section">
      <h2>Data management</h2>
      <div className="data-stats">
        <div><span className="big-num">{data.proposals.length}</span><span className="big-lbl">proposals stored</span></div>
        <div><span className="big-num">{bySource.seed}</span><span className="big-lbl">synthetic seed records{edited ? ` · ${edited} edited` : ''}</span></div>
        <div><span className="big-num">{bySource.user}</span><span className="big-lbl">created in this browser</span></div>
        <div><span className="big-num">{bySource.import}</span><span className="big-lbl">imported</span></div>
      </div>
      <p className="muted small">
        Stored in: <b>{storageLabel}</b>. This is local to this browser profile — not a shared database. Synthetic dataset generated {fmtDateTime(data.meta.seededAt)} (seed {data.meta.seed}).
      </p>
      <div className="action-grid">
        <ActionCard title="Import proposals" body="CSV per category with column mapping, preview, validation and duplicate checks." button={<Button icon={<IconUpload size={16} />} onClick={() => setImportOpen(true)}>Import CSV</Button>} />
        <ActionCard title="Export proposal records" body="Every proposal with all fields, notes and tags (opens in Excel)." button={<Button icon={<IconDownload size={16} />} onClick={exportAll}>Export CSV</Button>} />
        <ActionCard title="Export analytical summary" body="Monthly and YTD metrics for the team, each employee and each category." button={<Button icon={<IconDownload size={16} />} onClick={exportSummary}>Export summary</Button>} />
        <ActionCard title="Back up demonstration data" body="Full JSON snapshot including configuration and scoring versions." button={<Button icon={<IconDownload size={16} />} onClick={backup}>Download backup</Button>} />
        <ActionCard
          title="Restore a backup"
          body={restoreErr ? <span className="err">{restoreErr}</span> : 'Replaces all data in this browser with a backup file.'}
          button={
            <label className="btn btn-secondary btn-md file-btn">
              <IconUpload size={16} />
              <span>Choose backup</span>
              <input type="file" accept="application/json,.json" onChange={(e) => void onRestoreFile(e.target.files?.[0])} />
            </label>
          }
        />
        <ActionCard title="Reset demonstration data" body="Deletes every change and regenerates the original synthetic dataset." danger button={<Button variant="danger" icon={<IconRefresh size={16} />} onClick={() => setConfirmReset(true)}>Reset data</Button>} />
      </div>
      <ImportWizard open={importOpen} onClose={() => setImportOpen(false)} />
      <Modal
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset all demonstration data?"
        width={500}
        footer={
          <>
            <Button onClick={() => setConfirmReset(false)}>Cancel</Button>
            <Button variant="danger" onClick={async () => { setConfirmReset(false); await store.resetDemo(); toast('Demonstration data reset', { tone: 'success' }); }}>
              Reset everything
            </Button>
          </>
        }
      >
        <p className="prose">
          {shared && <b>Everyone using the shared workspace will see this reset. </b>}
          This permanently removes the {bySource.user + bySource.import} proposals you created or imported, all edits, notes, configuration changes and scoring versions stored in this browser, then regenerates the synthetic dataset, including the sample LTAs (LTAs you added are removed too). Update notes on the About page are kept. Download a backup first if you may need it. This cannot be undone.
        </p>
      </Modal>
      <Modal
        open={!!restore}
        onClose={() => setRestore(null)}
        title="Restore this backup?"
        width={500}
        footer={
          <>
            <Button onClick={() => setRestore(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => { store.replaceAll(restore!); setRestore(null); toast('Backup restored', { tone: 'success' }); }}>
              Replace current data
            </Button>
          </>
        }
      >
        <p className="prose">The backup contains {restore?.proposals.length} proposals{restore?.tasks ? `, ${restore.tasks.length} action items` : ''}{restore?.agreements ? `, ${restore.agreements.length} LTAs` : ''} and {restore?.employees.length} team members. Current data {shared ? 'for everyone in the shared workspace' : 'in this browser'} ({data.proposals.length} proposals) will be replaced.</p>
      </Modal>
    </section>
  );
}

function ActionCard({ title, body, button, danger }: { title: string; body: React.ReactNode; button: React.ReactNode; danger?: boolean }) {
  return (
    <div className={cx('action-card', danger && 'is-danger')}>
      <div>
        <h3>{title}</h3>
        <p className="muted small">{body}</p>
      </div>
      {button}
    </div>
  );
}

