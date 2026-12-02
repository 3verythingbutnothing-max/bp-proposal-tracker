import { useEffect, useMemo, useRef, useState } from 'react';
import type { Row } from '../domain/analytics';
import { addDays, diffDays, fmtDate, startOfWeek } from '../domain/dates';
import type { CategoryId, Employee, TierCode } from '../domain/types';
import { useLookups } from '../state/hooks';
import { store, useRows, useToday } from '../state/store';
import { EMPTY_BOARD_FILTERS, navigate, openProposal, setUI, toast, useUI, type BoardFilters } from '../state/ui';
import { toggleComplete } from '../ui/actions';
import { IconAlert, IconChevronDown, IconEdit, IconGrip, IconNote, IconPlus, IconRefresh, IconSearch, IconSettings, IconX } from '../ui/icons';
import { Avatar, Button, CategoryChip, ColorPicker, CompleteCheck, MultiSelect, Popover, Segmented, TagChip, TierBadge, cx, usePopover } from '../ui/primitives';
import { EMPLOYEE_SWATCHES } from '../ui/uiConstants';

function applyQuery(q: URLSearchParams): Partial<BoardFilters> | null {
  if (![...q.keys()].length) return null;
  const f: Partial<BoardFilters> = { ...EMPTY_BOARD_FILTERS };
  if (q.get('due')) f.due = q.get('due') as BoardFilters['due'];
  if (q.get('employee')) f.employeeIds = q.get('employee')!.split(',');
  if (q.get('category')) f.categoryIds = q.get('category')!.split(',') as CategoryId[];
  if (q.get('tier')) f.tiers = q.get('tier')!.split(',') as TierCode[];
  if (q.get('completed') === '1') f.showCompleted = 'expanded';
  return f;
}

export function Board() {
  const L = useLookups();
  const rows = useRows();
  const route = useUI((s) => s.route);
  const filters = useUI((s) => s.board);
  const today = useToday();
  const setF = (patch: Partial<BoardFilters>) => setUI((s) => ({ board: { ...s.board, ...patch } }));

  // Deep links from Overview (e.g. #/board?due=overdue) set the filters once.
  useEffect(() => {
    const f = applyQuery(route.query);
    if (f) {
      setUI((s) => ({ board: { ...s.board, ...f } }));
      history.replaceState(null, '', '#/board');
    }
  }, [route.query]);

  const weekEnd = addDays(startOfWeek(today), 6);
  const matches = useMemo(() => {
    const s = filters.search.trim().toLowerCase();
    return (r: Row) => {
      const p = r.p;
      if (s && !(p.bpNumber.toLowerCase().includes(s) || p.partNumber.toLowerCase().includes(s) || p.notes.some((n) => n.text.toLowerCase().includes(s)))) return false;
      if (filters.categoryIds.length && !filters.categoryIds.includes(p.category)) return false;
      if (filters.tagIds.length && !filters.tagIds.some((t) => p.tagIds.includes(t))) return false;
      if (filters.tiers.length && !filters.tiers.includes(r.complexity.tier ?? 'none')) return false;
      if (filters.refresh === 'original' && p.isRefresh) return false;
      if (filters.refresh === 'refresh' && !p.isRefresh) return false;
      if (filters.due !== 'any' && p.status === 'active') {
        if (filters.due === 'overdue' && !r.overdue) return false;
        if (filters.due === 'week' && !(p.dueDate && p.dueDate >= today && p.dueDate <= weekEnd)) return false;
        if (filters.due === 'next14' && !(p.dueDate && p.dueDate >= today && diffDays(today, p.dueDate) <= 14)) return false;
        if (filters.due === 'none' && p.dueDate) return false;
      }
      return true;
    };
  }, [filters, today, weekEnd]);

  const columns = L.employees.filter((e) => e.active || rows.some((r) => r.p.assigneeId === e.id && r.p.status === 'active'));
  const visibleCols = filters.employeeIds.length ? columns.filter((e) => filters.employeeIds.includes(e.id)) : columns;
  const filtering = JSON.stringify({ ...filters, showCompleted: 'x' }) !== JSON.stringify({ ...EMPTY_BOARD_FILTERS, showCompleted: 'x' });

  // Column drag (reorder buckets)
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [colOver, setColOver] = useState<string | null>(null);

  return (
    <div className="page page-board">
      <div className="page-head">
        <h1>Action Item Board</h1>
        <div className="page-actions">
          <div className="search-box">
            <IconSearch size={17} />
            <input value={filters.search} onChange={(e) => setF({ search: e.target.value })} placeholder="Search B&P, part number, notes" aria-label="Search the board" />
            {filters.search && (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => setF({ search: '' })} aria-label="Clear search">
                <IconX size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="filter-bar">
        <MultiSelect label="Employee" options={columns.map((e) => ({ value: e.id, label: e.displayName, color: e.color }))} value={filters.employeeIds} onChange={(v) => setF({ employeeIds: v })} />
        <MultiSelect label="Category" options={L.categories.map((c) => ({ value: c.id, label: c.name, color: c.color }))} value={filters.categoryIds} onChange={(v) => setF({ categoryIds: v })} />
        <MultiSelect label="Tag" searchable options={L.activeTags.map((t) => ({ value: t.id, label: t.name, color: t.color }))} value={filters.tagIds} onChange={(v) => setF({ tagIds: v })} />
        <MultiSelect
          label="Complexity"
          options={[...L.config.tiers.map((t) => ({ value: t.code as TierCode | 'none', label: `${t.code} ${t.label}`, color: t.color })), { value: 'none' as const, label: 'Unscored' }]}
          value={filters.tiers}
          onChange={(v) => setF({ tiers: v })}
        />
        <label className="filter-select">
          <span className="filter-label">Due</span>
          <select value={filters.due} onChange={(e) => setF({ due: e.target.value as BoardFilters['due'] })}>
            <option value="any">Any time</option>
            <option value="overdue">Overdue</option>
            <option value="week">Due this week</option>
            <option value="next14">Next 14 days</option>
            <option value="none">No due date</option>
          </select>
        </label>
        <Segmented
          size="sm"
          label="Refresh filter"
          value={filters.refresh}
          onChange={(v) => setF({ refresh: v })}
          options={[
            { value: 'all', label: 'All' },
            { value: 'original', label: 'Originals' },
            { value: 'refresh', label: 'Refreshes' },
          ]}
        />
        <Segmented
          size="sm"
          label="Completed tasks"
          value={filters.showCompleted}
          onChange={(v) => setF({ showCompleted: v })}
          options={[
            { value: 'collapsed', label: 'Active' },
            { value: 'expanded', label: 'With completed' },
          ]}
        />
        {filtering && (
          <button type="button" className="link-btn" onClick={() => setUI({ board: { ...EMPTY_BOARD_FILTERS, showCompleted: filters.showCompleted } })}>
            Clear filters
          </button>
        )}
      </div>
      <div className="board" role="list" aria-label="Employee buckets">
        {visibleCols.map((e) => (
          <Bucket
            key={e.id}
            employee={e}
            rows={rows.filter((r) => r.p.assigneeId === e.id || (r.p.status === 'completed' && r.ownerId === e.id))}
            matches={matches}
            filtering={filtering}
            expandCompleted={filters.showCompleted === 'expanded'}
            today={today}
            colDrag={{
              dragging: dragCol === e.id,
              over: colOver === e.id && dragCol !== e.id,
              onStart: () => setDragCol(e.id),
              onEnd: () => {
                setDragCol(null);
                setColOver(null);
              },
              onOver: () => dragCol && setColOver(e.id),
              onDrop: () => {
                if (!dragCol || dragCol === e.id) return;
                const ids = columns.map((c) => c.id).filter((id) => id !== dragCol);
                ids.splice(ids.indexOf(e.id) + (columns.findIndex((c) => c.id === dragCol) < columns.findIndex((c) => c.id === e.id) ? 1 : 0), 0, dragCol);
                store.reorderEmployees([...ids, ...L.employees.filter((x) => !ids.includes(x.id)).map((x) => x.id)]);
                toast('Bucket order saved');
              },
              active: !!dragCol,
            }}
          />
        ))}
        <button type="button" className="add-bucket" onClick={() => navigate('config', { section: 'team' })}>
          <IconPlus size={18} />
          Add team member
        </button>
      </div>
    </div>
  );
}

const DRAG_MIME = 'application/x-bp-proposal';
/** Id of the card currently being dragged (drop indices are computed without it). */
let draggingId: string | null = null;

function Bucket({
  employee,
  rows,
  matches,
  filtering,
  expandCompleted,
  today,
  colDrag,
}: {
  employee: Employee;
  rows: Row[];
  matches: (r: Row) => boolean;
  filtering: boolean;
  expandCompleted: boolean;
  today: string;
  colDrag: { dragging: boolean; over: boolean; active: boolean; onStart: () => void; onEnd: () => void; onOver: () => void; onDrop: () => void };
}) {
  const L = useLookups();
  const active = rows.filter((r) => r.p.status === 'active' && r.p.assigneeId === employee.id).sort((a, b) => a.p.order - b.p.order);
  const completed = rows.filter((r) => r.p.status === 'completed' && r.ownerId === employee.id).sort((a, b) => (b.p.completedDate ?? '').localeCompare(a.p.completedDate ?? ''));
  const shown = active.filter(matches);
  const shownDone = completed.filter(matches);
  const overdue = active.filter((r) => r.overdue).length;
  const [openDone, setOpenDone] = useState(false);
  const [doneLimit, setDoneLimit] = useState(12);
  useEffect(() => setOpenDone(expandCompleted), [expandCompleted]);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pop = usePopover();

  const indexFromY = (y: number) => {
    // Exclude the card being dragged so indices match the list without it.
    const cards = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-card]:not(.is-dragging)') ?? [])];
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return cards.length;
  };

  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropIndex(indexFromY(e.clientY));
  };

  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(DRAG_MIME);
    setDropIndex(null);
    if (!id) return;
    e.preventDefault();
    const idx = indexFromY(e.clientY);
    // Translate an index among *visible* cards into an index among all active cards.
    const visibleIds = shown.map((r) => r.p.id).filter((x) => x !== id);
    const beforeId = visibleIds[idx];
    const allIds = active.map((r) => r.p.id).filter((x) => x !== id);
    const target = beforeId ? allIds.indexOf(beforeId) : allIds.length;
    const prev = store.get(id);
    store.moveProposal(id, employee.id, target);
    if (prev && prev.assigneeId !== employee.id) {
      toast(`${prev.bpNumber} reassigned to ${employee.displayName}`, { action: { label: 'Undo', run: () => store.undo() } });
    }
  };

  return (
    <section
      className={cx('bucket', colDrag.dragging && 'is-col-dragging', colDrag.over && 'is-col-over')}
      style={{ ['--emp' as string]: employee.color }}
      role="listitem"
      aria-label={`${employee.displayName}: ${active.length} active`}
      onDragOver={(e) => {
        if (colDrag.active) {
          e.preventDefault();
          colDrag.onOver();
        }
      }}
      onDrop={(e) => {
        if (colDrag.active) {
          e.preventDefault();
          colDrag.onDrop();
        }
      }}
    >
      <header className="bucket-head">
        <span
          className="col-grip"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', employee.id);
            colDrag.onStart();
          }}
          onDragEnd={colDrag.onEnd}
          data-tip="Drag to reorder buckets"
          aria-label="Drag to reorder buckets"
          role="button"
          tabIndex={0}
        >
          <IconGrip size={16} />
        </span>
        <button type="button" className="bucket-identity" onClick={pop.toggle} aria-haspopup="dialog" aria-label={`${employee.displayName} — edit name and colour`}>
          <Avatar employee={employee} size={34} />
          <span className="bucket-name">{employee.displayName}</span>
          {!employee.active && <span className="mini-flag">Archived</span>}
        </button>
        <div className="bucket-counts">
          <span className="count-pill" data-tip="Active proposals">
            {active.length}
          </span>
          {overdue > 0 && (
            <span className="count-pill is-overdue" data-tip="Overdue">
              <IconAlert size={13} /> {overdue}
            </span>
          )}
        </div>
        <EmployeePopover employee={employee} anchor={pop.anchor} open={pop.open} onClose={pop.close} />
      </header>
      <Button variant="quiet" className="add-task" icon={<IconPlus size={16} />} onClick={() => setUI({ newProposal: { assigneeId: employee.id } })}>
        Add task
      </Button>
      <div ref={listRef} className={cx('card-list', dropIndex != null && 'is-drop-target')} onDragOver={onDragOver} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropIndex(null)} onDrop={onDrop}>
        {(() => {
          let slot = 0;
          return shown.map((r) => {
            const isDragged = r.p.id === draggingId;
            const lineHere = !isDragged && dropIndex === slot;
            if (!isDragged) slot++;
            return (
              <div key={r.p.id} className="card-slot">
                {lineHere && <div className="drop-line" />}
                <ProposalCard row={r} today={today} />
              </div>
            );
          });
        })()}
        {dropIndex != null && dropIndex === shown.filter((r) => r.p.id !== draggingId).length && <div className="drop-line" />}
        {!shown.length && <div className="bucket-empty">{filtering && active.length ? 'No proposals match the filters' : 'No active proposals'}</div>}
      </div>
      <div className="completed-section">
        <button type="button" className="completed-head" aria-expanded={openDone} onClick={() => setOpenDone((o) => !o)}>
          <IconChevronDown size={17} className={cx('chev', openDone && 'is-open')} />
          Completed tasks
          <span className="count-pill subtle">{filtering ? `${shownDone.length} / ${completed.length}` : completed.length}</span>
        </button>
        {openDone && (
          <div className="completed-list">
            {shownDone.slice(0, doneLimit).map((r) => (
              <ProposalCard key={r.p.id} row={r} today={today} done />
            ))}
            {shownDone.length > doneLimit && (
              <button type="button" className="link-btn more-done" onClick={() => setDoneLimit((n) => n + 20)}>
                Show more ({shownDone.length - doneLimit} remaining)
              </button>
            )}
            {!shownDone.length && <div className="bucket-empty">None</div>}
          </div>
        )}
      </div>
      {L.employees.length === 0 && null}
    </section>
  );
}

function ProposalCard({ row, today, done }: { row: Row; today: string; done?: boolean }) {
  const L = useLookups();
  const p = row.p;
  const [completing, setCompleting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [editingPart, setEditingPart] = useState(false);
  const cat = L.catById.get(p.category);
  const tags = p.tagIds.map((t) => L.tagById.get(t)).filter((t) => t && t.system !== 'refresh' && !t.archived).slice(0, 3);
  const extraTags = p.tagIds.filter((t) => L.tagById.get(t)?.system !== 'refresh').length - tags.length;
  const latest = [...p.notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at.localeCompare(a.at))[0];
  const dueIn = p.dueDate ? diffDays(today, p.dueDate) : null;
  const onCheck = () => {
    if (done) {
      toggleComplete(p.id);
      return;
    }
    setCompleting(true);
    setTimeout(() => toggleComplete(p.id), 260);
  };
  return (
    <article
      data-card
      className={cx('card', done && 'is-done', completing && 'is-completing', dragging && 'is-dragging', row.overdue && 'is-overdue')}
      draggable={!done && !editingPart}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, p.id);
        e.dataTransfer.effectAllowed = 'move';
        draggingId = p.id;
        setTimeout(() => setDragging(true), 0);
      }}
      onDragEnd={() => {
        draggingId = null;
        setDragging(false);
      }}
      onClick={() => openProposal(p.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openProposal(p.id);
        }
      }}
      tabIndex={0}
      aria-label={`${p.bpNumber}, ${cat?.name}, ${p.status === 'completed' ? `completed ${fmtDate(p.completedDate)}` : `due ${fmtDate(p.dueDate)}`}`}
    >
      <div className="card-top">
        <CompleteCheck checked={done || completing} onChange={onCheck} label={done ? `Reopen ${p.bpNumber}` : `Complete ${p.bpNumber}`} />
        <span className="card-bp mono">{p.bpNumber}</span>
        {p.isRefresh && (
          <span className="card-icon refresh" data-tip="Refresh">
            <IconRefresh size={15} />
          </span>
        )}
        <span className="card-spacer" />
        <TierBadge tier={row.complexity.tier} tiers={L.config.tiers} incomplete={!done} />
      </div>
      <CardPartNumber p={p} done={!!done} editing={editingPart} setEditing={setEditingPart} />
      <div className="card-mid">
        <CategoryChip category={cat} compact />
        {done ? (
          <span className="card-due">Done {fmtDate(p.completedDate)}</span>
        ) : p.dueDate ? (
          <span className={cx('card-due', row.overdue && 'is-overdue', dueIn != null && dueIn >= 0 && dueIn <= 2 && 'is-soon')}>
            {row.overdue && <IconAlert size={13} />}
            {row.overdue ? `${-dueIn!}d overdue` : dueIn === 0 ? 'Due today' : `Due ${fmtDate(p.dueDate)}`}
          </span>
        ) : (
          <span className="card-due muted">No due date</span>
        )}
      </div>
      {(tags.length > 0 || extraTags > 0) && (
        <div className="card-tags">
          {tags.map((t) => t && <TagChip key={t.id} tag={t} />)}
          {extraTags > 0 && <span className="tag tag-more">+{extraTags}</span>}
        </div>
      )}
      {latest && !done && (
        <div className="card-note">
          <IconNote size={14} />
          <span>{latest.text}</span>
          {p.notes.length > 1 && <span className="note-count">{p.notes.length}</span>}
        </div>
      )}
    </article>
  );
}

/** Part number shown on the card and editable in place, without opening the tracker. */
function CardPartNumber({ p, done, editing, setEditing }: { p: Row['p']; done: boolean; editing: boolean; setEditing: (v: boolean) => void }) {
  const [value, setValue] = useState(p.partNumber);
  useEffect(() => {
    if (!editing) setValue(p.partNumber);
  }, [p.partNumber, editing]);
  const commit = () => {
    const v = value.trim();
    if (v !== p.partNumber) {
      store.updateProposal(p.id, { partNumber: v }, { undo: `Part number ${p.bpNumber}` });
      toast(v ? `Part number saved for ${p.bpNumber}` : `Part number cleared for ${p.bpNumber}`, { action: { label: 'Undo', run: () => store.undo() } });
    }
    setEditing(false);
  };
  if (editing) {
    return (
      <div className="card-part-row" onClick={(e) => e.stopPropagation()}>
        <input
          className="card-part-input mono"
          autoFocus
          value={value}
          placeholder="Part number"
          aria-label={`Part number for ${p.bpNumber}`}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setValue(p.partNumber);
              setEditing(false);
            }
          }}
          onMouseDown={(e) => e.stopPropagation()}
        />
      </div>
    );
  }
  if (!p.partNumber && done) return null;
  return (
    <div className="card-part-row">
      <button
        type="button"
        className={cx('card-part', !p.partNumber && 'is-empty')}
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        onKeyDown={(e) => e.stopPropagation()}
        aria-label={p.partNumber ? `Edit part number ${p.partNumber}` : `Add part number to ${p.bpNumber}`}
      >
        {p.partNumber ? (
          <>
            <span className="card-part-label">PN</span>
            <span className="mono">{p.partNumber}</span>
            <IconEdit size={13} className="card-part-edit" />
          </>
        ) : (
          <>
            <IconPlus size={13} /> Part number
          </>
        )}
      </button>
    </div>
  );
}

function EmployeePopover({ employee, anchor, open, onClose }: { employee: Employee; anchor: HTMLElement | null; open: boolean; onClose: () => void }) {
  const [name, setName] = useState(employee.displayName);
  const [initials, setInitials] = useState(employee.initials);
  useEffect(() => {
    if (open) {
      setName(employee.displayName);
      setInitials(employee.initials);
    }
  }, [open, employee]);
  const save = () => {
    const patch: Partial<Employee> = {};
    if (name.trim() && name.trim() !== employee.displayName) patch.displayName = name.trim();
    if (initials.trim() && initials.trim().toUpperCase() !== employee.initials) patch.initials = initials.trim().toUpperCase().slice(0, 3);
    if (Object.keys(patch).length) store.updateEmployee(employee.id, patch);
  };
  return (
    <Popover anchor={anchor} open={open} onClose={() => { save(); onClose(); }} width={300}>
      <div className="emp-pop">
        <div className="emp-pop-head">
          <Avatar employee={{ ...employee, initials: initials || employee.initials }} size={40} />
          <div className="muted small">{employee.fullName}</div>
        </div>
        <div className="form-grid form-grid-tight">
          <label className="field">
            <span className="field-label">Display name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
          </label>
          <label className="field">
            <span className="field-label">Initials</span>
            <input className="input" value={initials} maxLength={3} onChange={(e) => setInitials(e.target.value.toUpperCase())} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
          </label>
        </div>
        <div className="field-label">Colour — used in every chart and avatar</div>
        <ColorPicker value={employee.color} swatches={EMPLOYEE_SWATCHES} onChange={(c) => store.updateEmployee(employee.id, { color: c })} />
        <button type="button" className="menu-item" onClick={() => { onClose(); navigate('config', { section: 'team' }); }}>
          <IconSettings size={16} /> Employee settings
        </button>
      </div>
    </Popover>
  );
}
