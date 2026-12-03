import { useMemo, useState } from 'react';
import { downloadText, parseCSV, toCSV } from '../domain/csv';
import { autoMap, buildCandidates, IMPORT_FIELDS, type ImportCandidate, type ImportField } from '../domain/importer';
import type { CategoryId } from '../domain/types';
import { useLookups } from '../state/hooks';
import { store, uid, useData } from '../state/store';
import { toast } from '../state/ui';
import { IconDownload, IconUpload } from './icons';
import { Button, Checkbox, Modal, Select, cx } from './primitives';

const TEMPLATE_HEADERS: Record<CategoryId, string[]> = {
  spares: ['B&P Number', 'Assigned To', 'Kickoff Date', 'Due Date', 'Date Completed', 'Part Number', 'Line Item Score', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Range BOMs', 'Notes'],
  repairs: ['B&P Number', 'Assigned To', 'Kickoff Date', 'Planning Start Date', 'Due Date', 'Date Completed', 'Part Number', 'Line Item Score', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Notes'],
  production: ['B&P Number', 'Assigned To', 'Kickoff Date', 'Due Date', 'Date Completed', 'Part Number', 'Line Item Score', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Range BOMs', 'Notes'],
  nuclear: ['B&P Number', 'Assigned To', 'Kickoff Date', 'Due Date', 'Date Completed', 'Part Number', 'Line Item Score', 'Commodity Group Score', 'New Supplier Score', 'Obsolescence Score', 'Other Engineering Support Score', 'Range BOMs', 'Notes'],
};

export function downloadTemplate(cat: CategoryId, name: string) {
  downloadText(`bp-tracker-template-${name.toLowerCase().replace(/\s+/g, '-')}.csv`, toCSV([TEMPLATE_HEADERS[cat]]));
}

export function ImportWizard({ open, onClose, defaultCategory = 'spares' }: { open: boolean; onClose: () => void; defaultCategory?: CategoryId }) {
  const L = useLookups();
  const existing = useData((d) => d.proposals);
  const actor = useData((d) => d.settings.simulatedUser);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fileName, setFileName] = useState('');
  const [category, setCategory] = useState<CategoryId>(defaultCategory);
  const [headers, setHeaders] = useState<string[]>([]);
  const [body, setBody] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ImportField[]>([]);
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [error, setError] = useState('');

  const reset = () => {
    setStep(1);
    setFileName('');
    setHeaders([]);
    setBody([]);
    setMapping([]);
    setCandidates([]);
    setError('');
  };
  const close = () => {
    reset();
    onClose();
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    if (/\.(xlsx|xlsm|xls)$/i.test(f.name)) {
      setError('This demonstration reads CSV files. In Excel, use File → Save As → CSV UTF-8, then import that file (one sheet per category).');
      return;
    }
    const text = await f.text();
    const rows = parseCSV(text);
    if (rows.length < 2) {
      setError('The file needs a header row and at least one record.');
      return;
    }
    setFileName(f.name);
    setHeaders(rows[0]);
    setBody(rows.slice(1));
    setMapping(autoMap(rows[0]));
    const guess = L.categories.find((c) => f.name.toLowerCase().includes(c.name.toLowerCase().split(' ')[0].toLowerCase()));
    if (guess) setCategory(guess.id);
    setStep(2);
  };

  const validate = () => {
    const now = new Date().toISOString();
    setCandidates(
      buildCandidates({
        rows: body,
        mapping,
        defaultCategory: category,
        employees: L.employees,
        categories: L.categories,
        tags: L.tags,
        existing,
        config: L.config,
        actor,
        makeId: () => uid('p'),
        now,
      }),
    );
    setStep(3);
  };

  const counts = useMemo(() => {
    const included = candidates.filter((c) => c.include);
    return {
      total: candidates.length,
      included: included.length,
      invalid: candidates.filter((c) => c.errors.length).length,
      duplicates: candidates.filter((c) => c.duplicateOf).length,
      hints: candidates.filter((c) => c.refreshHint).length,
      warnings: candidates.filter((c) => c.warnings.length && !c.errors.length).length,
    };
  }, [candidates]);

  const commit = () => {
    const list = candidates.filter((c) => c.include && !c.errors.length).map((c) => c.proposal);
    store.importProposals(list);
    toast(`Imported ${list.length} proposal${list.length === 1 ? '' : 's'}`, { tone: 'success', action: { label: 'Undo', run: () => store.undo() } });
    close();
  };

  const setCand = (i: number, patch: Partial<ImportCandidate> | ((c: ImportCandidate) => Partial<ImportCandidate>)) =>
    setCandidates((cs) => cs.map((c, j) => (j === i ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)));

  const mappedBpNumber = mapping.includes('bpNumber');
  const mappedAssignee = mapping.includes('assignee');

  return (
    <Modal
      open={open}
      onClose={close}
      title={step === 1 ? 'Import proposals' : step === 2 ? `Map columns — ${fileName}` : 'Review import'}
      width={step === 1 ? 620 : 980}
      footer={
        step === 1 ? (
          <Button onClick={close}>Cancel</Button>
        ) : step === 2 ? (
          <>
            {(!mappedBpNumber || !mappedAssignee) && <span className="err small foot-hint">Map B&P Number and Assigned To to continue.</span>}
            <Button onClick={reset}>Back</Button>
            <Button variant="primary" disabled={!mappedBpNumber || !mappedAssignee} onClick={validate}>
              Validate {body.length} rows
            </Button>
          </>
        ) : (
          <>
            <span className="muted small foot-hint">Nothing is saved until you confirm.</span>
            <Button onClick={() => setStep(2)}>Back</Button>
            <Button variant="primary" disabled={!counts.included} onClick={commit}>
              Import {counts.included} record{counts.included === 1 ? '' : 's'}
            </Button>
          </>
        )
      }
    >
      {step === 1 && (
        <div className="stack-lg">
          <div className="field">
            <span className="field-label">Source sheet category</span>
            <div className="cat-choice">
              {L.categories.map((c) => (
                <button key={c.id} type="button" className={cx('cat-option', category === c.id && 'is-on')} style={{ ['--cat' as string]: c.color }} onClick={() => setCategory(c.id)} aria-pressed={category === c.id}>
                  <span className="cat-swatch" />
                  {c.name}
                </button>
              ))}
            </div>
            <span className="field-hint">Used when the file has no Category column.</span>
          </div>
          <label className="dropzone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void onFile(e.dataTransfer.files[0]); }}>
            <IconUpload size={26} />
            <b>Choose a CSV file</b>
            <span className="muted">or drop it here · CSV / TSV exported from Excel</span>
            <input type="file" accept=".csv,.tsv,.txt,.xlsx,.xls" onChange={(e) => void onFile(e.target.files?.[0])} />
          </label>
          {error && <div className="inline-warn">{error}</div>}
          <div className="row-between">
            <span className="muted small">Use synthetic or approved demonstration data only. Do not upload internal workbooks.</span>
            <Button size="sm" variant="ghost" icon={<IconDownload size={15} />} onClick={() => downloadTemplate(category, L.catById.get(category)!.name)}>
              {L.catById.get(category)?.name} template
            </Button>
          </div>
        </div>
      )}
      {step === 2 && (
        <div className="stack-lg">
          <div className="map-table-wrap">
            <table className="map-table">
              <thead>
                <tr>
                  <th>File column</th>
                  <th>Maps to</th>
                  <th>Sample values</th>
                </tr>
              </thead>
              <tbody>
                {headers.map((h, i) => (
                  <tr key={i}>
                    <td className="strong">{h || <span className="muted">(blank)</span>}</td>
                    <td>
                      <Select
                        size="sm"
                        label={`Map column ${h || i + 1}`}
                        className={cx(mapping[i] === 'ignore' && 'is-muted')}
                        value={mapping[i]}
                        onChange={(v) => setMapping((m) => m.map((x, j) => (j === i ? v : x)))}
                        options={[
                          { value: 'ignore' as ImportField, label: 'Ignore' },
                          ...IMPORT_FIELDS.map((f) => ({ value: f.key, label: f.label, disabled: mapping.includes(f.key) && mapping[i] !== f.key, hint: mapping.includes(f.key) && mapping[i] !== f.key ? 'Used' : undefined })),
                        ]}
                      />
                    </td>
                    <td className="muted sample">
                      {body
                        .slice(0, 3)
                        .map((r) => r[i])
                        .filter(Boolean)
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Weighted score and tier columns are ignored — they are recalculated from the scores with the active configuration.</p>
        </div>
      )}
      {step === 3 && (
        <div className="stack-lg">
          <div className="import-summary">
            <div>
              <b>{counts.total}</b> rows
            </div>
            <div className="good">
              <b>{counts.included}</b> selected
            </div>
            <div className="bad">
              <b>{counts.invalid}</b> invalid
            </div>
            <div>
              <b>{counts.duplicates}</b> duplicates
            </div>
            <div>
              <b>{counts.hints}</b> possible refreshes
            </div>
            <div>
              <b>{counts.warnings}</b> with warnings
            </div>
          </div>
          <div className="map-table-wrap tall">
            <table className="map-table review-table">
              <thead>
                <tr>
                  <th>Import</th>
                  <th>Row</th>
                  <th>B&P</th>
                  <th>Owner</th>
                  <th>Status</th>
                  <th>Refresh</th>
                  <th>Issues</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c, i) => (
                  <tr key={i} className={cx(c.errors.length > 0 && 'is-invalid')}>
                    <td>
                      <Checkbox checked={c.include} onChange={(v) => setCand(i, { include: v })} label={`Import row ${c.rowNumber}`} />
                    </td>
                    <td className="muted">{c.rowNumber}</td>
                    <td className="mono strong">{c.proposal.bpNumber || '—'}</td>
                    <td>{L.empById.get(c.proposal.assigneeId)?.displayName ?? '—'}</td>
                    <td>{c.proposal.status === 'completed' ? 'Completed' : 'Active'}</td>
                    <td>
                      <Checkbox
                        checked={c.proposal.isRefresh}
                        onChange={(v) => setCand(i, (x) => ({ proposal: { ...x.proposal, isRefresh: v } }))}
                        label={`Row ${c.rowNumber} is a refresh`}
                      />
                    </td>
                    <td className="issues">
                      {c.errors.map((e) => (
                        <div key={e} className="err">
                          {e}
                        </div>
                      ))}
                      {c.warnings.map((w) => (
                        <div key={w} className="warn">
                          {w}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Invalid rows cannot be imported. Rows whose notes mention “refresh” are flagged but not classified until you tick Refresh.</p>
        </div>
      )}
    </Modal>
  );
}
