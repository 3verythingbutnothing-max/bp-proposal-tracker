import { useEffect, useState } from 'react';
import { addBusinessDays, fmtDate, isValidISO, todayISO } from '../domain/dates';
import { emptyComplexity } from '../domain/scoring';
import type { CategoryId, ComplexityInputs } from '../domain/types';
import { useLookups } from '../state/hooks';
import { store, useData } from '../state/store';
import { openProposal, toast } from '../state/ui';
import { ComplexityScorer } from './ComplexityScorer';
import { IconChevronDown } from './icons';
import { Avatar, Button, Field, Modal, Toggle, cx } from './primitives';
import { TagPicker } from './TagPicker';
import { TAG_SWATCH } from './uiConstants';

/** Create a proposal. Only B&P, category and owner are required; everything else can follow later. */
export function NewProposalModal({ open, preset, onClose }: { open: boolean; preset: { assigneeId?: string; category?: CategoryId }; onClose: () => void }) {
  const L = useLookups();
  const proposals = useData((d) => d.proposals);
  const holidays = useData((d) => d.settings.holidays);
  const [bpNumber, setBnp] = useState('');
  const [category, setCategory] = useState<CategoryId>('spares');
  const [assigneeId, setAssigneeId] = useState('');
  const [kickoff, setKickoff] = useState(todayISO());
  const [planning, setPlanning] = useState<string>('');
  const [due, setDue] = useState('');
  const [part, setPart] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [isRefresh, setIsRefresh] = useState(false);
  const [note, setNote] = useState('');
  const [showScore, setShowScore] = useState(false);
  const [complexity, setComplexity] = useState<ComplexityInputs>(emptyComplexity());
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBnp('');
    setCategory(preset.category ?? 'spares');
    setAssigneeId(preset.assigneeId ?? L.activeEmployees[0]?.id ?? '');
    setKickoff(todayISO());
    setPlanning('');
    setDue(addBusinessDays(todayISO(), 10, holidays));
    setPart('');
    setTagIds([]);
    setIsRefresh(false);
    setNote('');
    setShowScore(false);
    setComplexity(emptyComplexity());
    setTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cat = L.catById.get(category);
  const existing = bpNumber.trim() ? proposals.filter((p) => p.bpNumber.toLowerCase() === bpNumber.trim().toLowerCase()) : [];
  const errors = {
    bpNumber: !bpNumber.trim() ? 'B&P number is required.' : null,
    assignee: !assigneeId ? 'Choose an owner.' : null,
    due: due && kickoff && due < kickoff ? 'Due date is before kickoff.' : null,
  };
  const valid = !errors.bpNumber && !errors.assignee && !errors.due;

  const submit = () => {
    setTouched(true);
    if (!valid) return;
    const latestOriginal = existing.filter((p) => p.status === 'completed').sort((a, b) => (b.completedDate ?? '').localeCompare(a.completedDate ?? ''))[0];
    const id = store.createProposal(
      {
        bpNumber,
        category,
        assigneeId,
        kickoffDate: isValidISO(kickoff) ? kickoff : null,
        planningStartDate: cat?.usesPlanningStart && isValidISO(planning) ? planning : null,
        dueDate: isValidISO(due) ? due : null,
        partNumber: part,
        tagIds,
        isRefresh,
        originalId: isRefresh ? latestOriginal?.id ?? null : null,
        complexity,
      },
      note,
    );
    onClose();
    toast(`${bpNumber.trim()} created for ${L.empById.get(assigneeId)?.displayName}`, { tone: 'success', action: { label: 'Open', run: () => openProposal(id) } });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New proposal"
      width={760}
      footer={
        <>
          <span className="muted small foot-hint">Only B&P number, category and owner are required.</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={touched && !valid}>
            Create proposal
          </Button>
        </>
      }
    >
      <form
        className="stack-lg"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="form-grid">
          <Field label="B&P number" required hint={touched && errors.bpNumber ? <span className="err">{errors.bpNumber}</span> : undefined}>
            <input className={cx('input mono', touched && errors.bpNumber && 'is-invalid')} value={bpNumber} onChange={(e) => setBnp(e.target.value)} placeholder="B&P-26-0000" data-autofocus />
          </Field>
          <Field label="Part number">
            <input className="input mono" value={part} onChange={(e) => setPart(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        {existing.length > 0 && (
          <div className="inline-info">
            {existing.length} existing record{existing.length > 1 ? 's' : ''} use this B&P (latest kickoff {fmtDate(existing.map((p) => p.kickoffDate ?? '').sort().pop(), true)}). A repeated B&P is usually a refresh — it will be stored as a separate record.
            {!isRefresh && (
              <button type="button" className="link-btn" onClick={() => setIsRefresh(true)}>
                Mark as refresh
              </button>
            )}
          </div>
        )}
        <Field label="Proposal category" required>
          <div className="cat-choice" role="radiogroup" aria-label="Proposal category">
            {L.categories.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={category === c.id} className={cx('cat-option', category === c.id && 'is-on')} style={{ ['--cat' as string]: c.color }} onClick={() => setCategory(c.id)}>
                <span className="cat-swatch" />
                {c.name}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Assigned to" required>
          <div className="emp-choice" role="radiogroup" aria-label="Assigned to">
            {L.activeEmployees.map((e) => (
              <button key={e.id} type="button" role="radio" aria-checked={assigneeId === e.id} className={cx('emp-option', assigneeId === e.id && 'is-on')} style={{ ['--emp' as string]: e.color }} onClick={() => setAssigneeId(e.id)}>
                <Avatar employee={e} size={26} />
                {e.displayName}
              </button>
            ))}
          </div>
        </Field>
        <div className="form-grid form-grid-3">
          <Field label="Kickoff date">
            <input type="date" className="input" value={kickoff} onChange={(e) => setKickoff(e.target.value)} />
          </Field>
          {cat?.usesPlanningStart && (
            <Field label="Planning start date">
              <input type="date" className="input" value={planning} onChange={(e) => setPlanning(e.target.value)} />
            </Field>
          )}
          <Field label="Due date" hint={errors.due ? <span className="err">{errors.due}</span> : undefined}>
            <input type="date" className={cx('input', errors.due && 'is-invalid')} value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <Field label="Tags">
          <TagPicker tags={L.tags} value={tagIds} onChange={(ids) => { setTagIds(ids); setIsRefresh(ids.includes('tag-refresh')); }} onCreate={(name) => store.addTag(name, TAG_SWATCH)} />
        </Field>
        <Toggle
          checked={isRefresh}
          onChange={(v) => {
            setIsRefresh(v);
            setTagIds((t) => (v ? [...new Set([...t, 'tag-refresh'])] : t.filter((x) => x !== 'tag-refresh')));
          }}
          label="This proposal is a refresh"
        />
        <Field label="First note">
          <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional — e.g. BOM received, RFQs going out today." />
        </Field>
        <div className="collapsible">
          <button type="button" className="collapse-head" aria-expanded={showScore} onClick={() => setShowScore((s) => !s)}>
            <IconChevronDown size={18} className={cx('chev', showScore && 'is-open')} />
            Complexity scoring <span className="muted">— optional now, can be completed later</span>
          </button>
          {showScore && (
            <div className="collapse-body">
              <ComplexityScorer inputs={complexity} onChange={setComplexity} config={L.config} category={cat} />
            </div>
          )}
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Create a refresh from a completed proposal: keeps the original, links the new record. */
export function RefreshModal({ originalId, onClose }: { originalId: string | null; onClose: () => void }) {
  const L = useLookups();
  const holidays = useData((d) => d.settings.holidays);
  const original = useData((d) => (originalId ? d.proposals.find((p) => p.id === originalId) : undefined));
  const [assigneeId, setAssigneeId] = useState('');
  const [kickoff, setKickoff] = useState(todayISO());
  const [due, setDue] = useState('');
  const [note, setNote] = useState('Refresh requested due to expired supplier quotations.');
  useEffect(() => {
    if (!original) return;
    setAssigneeId(L.empById.get(original.assigneeId)?.active ? original.assigneeId : L.activeEmployees[0]?.id ?? '');
    setKickoff(todayISO());
    setDue(addBusinessDays(todayISO(), 7, holidays));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalId]);
  if (!original) return <Modal open={false} onClose={onClose} title="">{null}</Modal>;
  const submit = () => {
    const id = store.createRefresh(original.id, { assigneeId, kickoffDate: kickoff, dueDate: isValidISO(due) ? due : null, note });
    onClose();
    if (id) {
      toast(`Refresh of ${original.bpNumber} created`, { tone: 'success' });
      openProposal(id);
    }
  };
  return (
    <Modal
      open={!!originalId}
      onClose={onClose}
      title={`Create refresh — ${original.bpNumber}`}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!assigneeId || (!!due && due < kickoff)}>
            Create refresh
          </Button>
        </>
      }
    >
      <div className="stack-lg">
        <p className="muted">
          The original (completed {fmtDate(original.completedDate, true)}) is preserved. The refresh keeps the B&P and part number, carries forward tags and complexity inputs, and gets its own record, dates and completion.
        </p>
        <Field label="Assigned to">
          <div className="emp-choice">
            {L.activeEmployees.map((e) => (
              <button key={e.id} type="button" className={cx('emp-option', assigneeId === e.id && 'is-on')} style={{ ['--emp' as string]: e.color }} onClick={() => setAssigneeId(e.id)} aria-pressed={assigneeId === e.id}>
                <Avatar employee={e} size={26} />
                {e.displayName}
              </button>
            ))}
          </div>
        </Field>
        <div className="form-grid">
          <Field label="Kickoff date">
            <input type="date" className="input" value={kickoff} onChange={(e) => setKickoff(e.target.value)} />
          </Field>
          <Field label="Due date">
            <input type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <Field label="Note">
          <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
