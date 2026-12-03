import { useEffect, useMemo, useState } from 'react';
import { fmtDate, isValidISO } from '../domain/dates';
import type { CategoryId, CustomColumn, CustomColumnType, CustomValue, Proposal } from '../domain/types';
import { useLookups } from '../state/hooks';
import { store, useData } from '../state/store';
import { toast } from '../state/ui';
import { IconCheck, IconPlus, IconTrash, IconX } from './icons';
import { Button, Checkbox, Field, Modal, Segmented, Select, cx } from './primitives';

export const COLUMN_TYPES: { value: CustomColumnType; label: string; hint: string }[] = [
  { value: 'text', label: 'Text', hint: 'Free text' },
  { value: 'number', label: 'Number', hint: 'Whole or decimal numbers' },
  { value: 'date', label: 'Date', hint: 'A calendar date' },
  { value: 'select', label: 'Dropdown', hint: 'Pick one from a list' },
  { value: 'checkbox', label: 'Checkbox', hint: 'Yes or no' },
];

export const typeLabel = (t: CustomColumnType) => COLUMN_TYPES.find((x) => x.value === t)?.label ?? t;

/** Custom columns that apply to a category, in their configured order. */
export function columnsFor(cols: CustomColumn[], category: CategoryId) {
  return cols.filter((c) => !c.categories.length || c.categories.includes(category));
}

/** How many proposals hold a value for the column. */
export function useColumnUsage() {
  const proposals = useData((d) => d.proposals);
  return useMemo(() => {
    const m = new Map<string, number>();
    for (const p of proposals) for (const [k, v] of Object.entries(p.custom ?? {})) if (v != null && v !== '') m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  }, [proposals]);
}

export function formatCustom(col: CustomColumn, v: CustomValue | undefined): string {
  if (v == null || v === '') return '';
  if (col.type === 'checkbox') return v ? 'Yes' : 'No';
  if (col.type === 'date') return fmtDate(String(v), true);
  return String(v);
}

/** Remove a column for everyone, with Undo. */
export function removeColumn(col: CustomColumn) {
  const res = store.removeCustomColumn(col.id);
  if (!res) return;
  toast(`“${col.name}” column removed`, { action: { label: 'Undo', run: () => store.restoreCustomColumn(res.column, res.index) } });
}

/** Add or edit a custom Proposal Tracker column. */
export function CustomColumnModal({ open, onClose, column, defaultCategory }: { open: boolean; onClose: () => void; column?: CustomColumn | null; defaultCategory?: CategoryId }) {
  const L = useLookups();
  const all = useData((d) => d.settings.customColumns);
  const usage = useColumnUsage();
  const editing = !!column;
  const [name, setName] = useState('');
  const [type, setType] = useState<CustomColumnType>('text');
  const [options, setOptions] = useState<string[]>([]);
  const [newOpt, setNewOpt] = useState('');
  const [cats, setCats] = useState<CategoryId[]>([]);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(column?.name ?? '');
    setType(column?.type ?? 'text');
    setOptions(column?.options ?? []);
    setNewOpt('');
    setCats(column ? (column.categories.length ? column.categories : L.categories.map((c) => c.id)) : defaultCategory ? [defaultCategory] : L.categories.map((c) => c.id));
    setTried(false);
    // Only reset when the dialog opens or switches column (not on every data change).
  }, [open, column?.id]);

  const used = column ? usage.get(column.id) ?? 0 : 0;
  const typeLocked = editing && used > 0;
  const trimmed = name.trim();
  const dup = all.some((c) => c.id !== column?.id && c.name.trim().toLowerCase() === trimmed.toLowerCase());
  const pendingOpts = newOpt.trim() ? [...options, newOpt.trim()] : options;
  const issues = [
    !trimmed && 'Give the column a name.',
    dup && 'Another custom column already uses that name.',
    !cats.length && 'Pick at least one category.',
    type === 'select' && !pendingOpts.some((o) => o.trim()) && 'Add at least one dropdown choice.',
  ].filter(Boolean) as string[];

  const addOpt = () => {
    const v = newOpt.trim();
    if (!v) return;
    if (!options.some((o) => o.toLowerCase() === v.toLowerCase())) setOptions([...options, v]);
    setNewOpt('');
  };

  const save = () => {
    setTried(true);
    if (issues.length) return;
    const categories = cats.length === L.categories.length ? [] : cats;
    if (column) {
      store.updateCustomColumn(column.id, { name: trimmed, type, options: pendingOpts, categories });
      toast(`“${trimmed}” column updated`, { tone: 'success' });
    } else {
      store.addCustomColumn({ name: trimmed, type, options: pendingOpts, categories });
      toast(`“${trimmed}” column added`, { tone: 'success' });
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      title={editing ? `Edit column` : 'Add a column'}
      footer={
        <>
          {editing && (
            <Button variant="ghost" className="btn-danger-text foot-left" icon={<IconTrash size={16} />} onClick={() => { onClose(); removeColumn(column!); }}>
              Remove column
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={editing ? <IconCheck size={16} /> : <IconPlus size={16} />} onClick={save}>
            {editing ? 'Save' : 'Add column'}
          </Button>
        </>
      }
    >
      <div className="stack-lg col-modal">
        <Field label="Column name" required>
          <input className={cx('input', tried && (!trimmed || dup) && 'is-invalid')} autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Customer, Contract value, RFQ received" onKeyDown={(e) => e.key === 'Enter' && type !== 'select' && save()} />
        </Field>
        <Field label="Type" hint={typeLocked ? `Locked: ${used} proposal${used === 1 ? '' : 's'} already have a value. Clear them or make a new column to change type.` : COLUMN_TYPES.find((t) => t.value === type)?.hint}>
          {typeLocked ? (
            <div className="input is-static">{typeLabel(type)}</div>
          ) : (
            <Segmented label="Column type" value={type} onChange={setType} options={COLUMN_TYPES.map((t) => ({ value: t.value, label: t.label }))} />
          )}
        </Field>
        {type === 'select' && (
          <Field label="Dropdown choices" required>
            <div className="opt-editor">
              {options.map((o, i) => (
                <div key={i} className="opt-editor-row">
                  <input className="input input-sm" value={o} aria-label={`Choice ${i + 1}`} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
                  <button type="button" className="icon-btn icon-btn-sm" aria-label={`Remove ${o || 'choice'}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                    <IconX size={14} />
                  </button>
                </div>
              ))}
              <div className="opt-editor-row">
                <input
                  className={cx('input input-sm', tried && type === 'select' && !pendingOpts.length && 'is-invalid')}
                  value={newOpt}
                  placeholder={options.length ? 'Add another choice' : 'First choice'}
                  aria-label="New choice"
                  onChange={(e) => setNewOpt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addOpt();
                    }
                  }}
                />
                <Button size="sm" icon={<IconPlus size={15} />} onClick={addOpt} disabled={!newOpt.trim()}>
                  Add
                </Button>
              </div>
            </div>
          </Field>
        )}
        <Field label="Show on" hint="Which Proposal Tracker tabs get this column.">
          <div className="cat-checks">
            {L.categories.map((c) => {
              const on = cats.includes(c.id);
              return (
                <button key={c.id} type="button" className={cx('cat-check', on && 'is-on')} aria-pressed={on} onClick={() => setCats(on ? cats.filter((x) => x !== c.id) : [...cats, c.id])} style={{ ['--cat' as string]: c.color }}>
                  <span className="check-box">{on && <IconCheck size={13} />}</span>
                  <span className="cat-swatch" />
                  {c.name}
                </button>
              );
            })}
          </div>
        </Field>
        {tried && issues.length > 0 && (
          <ul className="form-issues" role="alert">
            {issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        )}
        <p className="muted small">Custom columns are shared: in live mode everyone sees the change. Hiding a column from the Columns menu only affects this browser.</p>
      </div>
    </Modal>
  );
}

/** Field-style editor for a custom value (proposal drawer). */
export function CustomFieldInput({ col, p }: { col: CustomColumn; p: Proposal }) {
  const v = p.custom?.[col.id] ?? null;
  const set = (nv: CustomValue) => store.setCustomValue(p.id, col.id, nv);
  const [text, setText] = useState(v == null ? '' : String(v));
  useEffect(() => setText(v == null ? '' : String(v)), [v]);
  switch (col.type) {
    case 'checkbox':
      return (
        <label className="custom-check">
          <Checkbox checked={v === true} onChange={(c) => set(c)} label={col.name} />
          <span>{v === true ? 'Yes' : 'No'}</span>
        </label>
      );
    case 'select':
      return <Select label={col.name} value={v == null ? '' : String(v)} onChange={(nv) => set(nv || null)} placeholder="Not set" options={[{ value: '', label: 'Not set' }, ...col.options.map((o) => ({ value: o, label: o })), ...(v != null && !col.options.includes(String(v)) ? [{ value: String(v), label: String(v), hint: 'Old choice' }] : [])]} />;
    case 'date':
      return <input type="date" className="input" value={text} aria-label={col.name} onChange={(e) => { setText(e.target.value); if (!e.target.value || isValidISO(e.target.value)) set(e.target.value || null); }} />;
    case 'number':
      return (
        <input
          type="number"
          className="input"
          value={text}
          aria-label={col.name}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const n = text.trim() === '' ? null : Number(text);
            set(n == null || !Number.isFinite(n) ? null : n);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      );
    default:
      return <input className="input" value={text} aria-label={col.name} placeholder="Add a value" onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== (v ?? '') && set(text.trim() || null)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
  }
}
