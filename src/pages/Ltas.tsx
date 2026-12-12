import { useEffect, useMemo, useState } from 'react';
import { downloadText, toCSV } from '../domain/csv';
import { fmtDate } from '../domain/dates';
import { countsTowardGoal, goalProgress, involves, ltaStatus, personKey, personName, roleOf, type LtaStatus } from '../domain/lta';
import type { Agreement } from '../domain/types';
import { useLookups } from '../state/hooks';
import { store, useData, useToday } from '../state/store';
import { navigate, toast, useUI } from '../state/ui';
import { IconDownload, IconPlus, IconSearch, IconX } from '../ui/icons';
import { FileRef, GoalBar, LtaEditor, LtaStatusPill, OffGoalChip, PeopleStack, PersonName, endsIn } from '../ui/LtaParts';
import { Button, EmptyState, MultiSelect, Segmented, Select, cx } from '../ui/primitives';

type StatusFilter = 'all' | LtaStatus;
type GoalFilter = 'all' | 'yes' | 'no';
type SortKey = 'supplier' | 'owner' | 'signed' | 'expires';

export function Ltas() {
  const L = useLookups();
  const today = useToday();
  const agreements = useData((d) => d.agreements);
  const goal = useData((d) => d.settings.ltaGoal);
  const windowDays = useData((d) => d.settings.ltaExpiringDays);
  const route = useUI((s) => s.route);
  const initialStatus = (route.query.get('status') as StatusFilter | null) ?? 'all';
  const [status, setStatus] = useState<StatusFilter>(['all', 'active', 'expiring', 'expired'].includes(initialStatus) ? initialStatus : 'all');
  const [search, setSearch] = useState('');
  const [who, setWho] = useState<string[]>(route.query.get('person') ? [route.query.get('person')!] : []);
  const [year, setYear] = useState<string>(route.query.get('year') ?? 'all');
  const [inGoal, setInGoal] = useState<GoalFilter>((['yes', 'no'] as const).find((v) => v === route.query.get('goal')) ?? 'all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'signed', dir: -1 });
  const [editor, setEditor] = useState<{ agreement: Agreement | null } | null>(null);

  // Links from Analytics (#/ltas?status=expiring) update the filter while already on the page.
  useEffect(() => {
    const s = route.query.get('status') as StatusFilter | null;
    if (s && ['all', 'active', 'expiring', 'expired'].includes(s)) setStatus(s);
  }, [route.query]);

  const thisYear = Number(today.slice(0, 4));
  const bandYear = year === 'all' ? thisYear : Number(year);
  const progress = goalProgress(agreements, bandYear, goal, today);
  const statusOf = (a: Agreement) => ltaStatus(a, today, windowDays);
  const counts = useMemo(() => {
    const c = { active: 0, expiring: 0, expired: 0 };
    for (const a of agreements) c[ltaStatus(a, today, windowDays)]++;
    return c;
  }, [agreements, today, windowDays]);
  const years = useMemo(() => [...new Set([thisYear, ...agreements.map((a) => Number(a.signedDate.slice(0, 4)))])].sort((a, b) => b - a), [agreements, thisYear]);
  const peopleOptions = useMemo(() => {
    const m = new Map<string, { value: string; label: string; color?: string }>();
    for (const e of L.employees) m.set(`emp:${e.id}`, { value: `emp:${e.id}`, label: e.displayName, color: e.color });
    for (const a of agreements) for (const p of [a.owner, ...a.collaborators]) if (!m.has(personKey(p))) m.set(personKey(p), { value: personKey(p), label: roleOf(p) ? `${p.name} (${roleOf(p)!.short})` : p.name, color: '#7B8490' });
    return [...m.values()];
  }, [agreements, L.employees]);

  const q = search.trim().toLowerCase();
  const list = agreements
    .filter((a) => status === 'all' || statusOf(a) === status)
    .filter((a) => year === 'all' || a.signedDate.startsWith(year))
    .filter((a) => inGoal === 'all' || countsTowardGoal(a) === (inGoal === 'yes'))
    .filter((a) => !who.length || who.some((k) => involves(a, k)))
    .filter(
      (a) =>
        !q ||
        a.supplier.toLowerCase().includes(q) ||
        a.partNumbers.some((p) => p.toLowerCase().includes(q)) ||
        [a.owner, ...a.collaborators].some((p) => personName(p, L.empById).toLowerCase().includes(q)) ||
        a.notes.toLowerCase().includes(q) ||
        a.fileRef.toLowerCase().includes(q),
    )
    .sort((a, b) => {
      const v = (x: Agreement) =>
        sort.key === 'supplier' ? x.supplier.toLowerCase() : sort.key === 'owner' ? personName(x.owner, L.empById).toLowerCase() : sort.key === 'signed' ? x.signedDate : x.expiresDate ?? (sort.dir === 1 ? '9999' : '0000');
      return v(a) < v(b) ? -sort.dir : v(a) > v(b) ? sort.dir : b.signedDate.localeCompare(a.signedDate);
    });
  const samples = agreements.filter((a) => a.source === 'seed').length;
  const filtered = status !== 'all' || year !== 'all' || inGoal !== 'all' || who.length > 0 || !!q;
  const clear = () => {
    setStatus('all');
    setYear('all');
    setInGoal('all');
    setWho([]);
    setSearch('');
  };

  const exportCSV = () => {
    const rows = list.map((a) => [
      a.supplier,
      a.partNumbers.join('; '),
      personName(a.owner, L.empById),
      roleOf(a.owner)?.label ?? 'Team',
      a.collaborators.map((p) => personName(p, L.empById)).join('; '),
      countsTowardGoal(a) ? 'Yes' : 'No',
      a.signedDate,
      a.expiresDate ?? '',
      { active: 'Active', expiring: 'Expiring soon', expired: 'Expired' }[statusOf(a)],
      a.fileRef,
      a.notes,
    ]);
    downloadText(`bp-tracker-ltas-${today}.csv`, toCSV([['Supplier', 'Part numbers', 'Owner', 'Owner role', 'Collaborators', 'Counts toward goal', 'Date made', 'Expiration date', 'Status', 'Where saved', 'Notes'], ...rows]));
    toast(`Exported ${rows.length} LTA${rows.length === 1 ? '' : 's'}`);
  };

  const removeSamples = () => {
    const gone = store.removeSampleAgreements();
    if (gone.length) toast(`Removed ${gone.length} sample LTAs`, { action: { label: 'Undo', run: () => store.restoreAgreements(gone) } });
  };

  const th = (key: SortKey, label: string) => {
    const on = sort.key === key;
    return (
      <th aria-sort={on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="th-btn" onClick={() => setSort(on ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'signed' ? -1 : 1 })}>
          <span>{label}</span>
          <span className={cx('sort-ind', on && 'is-on')}>{on && sort.dir === -1 ? '↓' : '↑'}</span>
        </button>
      </th>
    );
  };

  const paceText =
    bandYear > thisYear
      ? 'This year hasn’t started yet.'
      : progress.signed >= goal
        ? `Goal reached${progress.signed > goal ? `, ${progress.signed - goal} over` : ''}.`
        : progress.complete
          ? `Finished ${progress.remaining} short of the goal.`
          : progress.ahead >= 0.5
            ? `Ahead of pace. An even pace would be ${Math.round(progress.pace)} by now.`
            : progress.ahead <= -0.5
              ? `Behind pace. An even pace would be ${Math.round(progress.pace)} by now.`
              : 'On pace for the year.';

  return (
    <div className="page page-ltas">
      <div className="page-head">
        <h1>Long-term agreements</h1>
        <span className="page-meta">LTAs</span>
        <div className="page-actions">
          <Button icon={<IconDownload size={17} />} onClick={exportCSV} disabled={!list.length}>
            Export CSV
          </Button>
          <Button variant="primary" icon={<IconPlus size={17} />} onClick={() => setEditor({ agreement: null })}>
            New LTA
          </Button>
        </div>
      </div>

      <section className="lta-summary" aria-label="LTA summary">
        <div className="lta-goal">
          <div className="lta-goal-head">
            <span className="kpi-label">{bandYear} goal</span>
            <a className="link-btn" href="#/config?section=ltas">
              Change goal
            </a>
          </div>
          <div className="lta-goal-value">
            <span className="kpi-value">{progress.signed}</span>
            <span className="lta-goal-of">of {goal} signed</span>
          </div>
          <GoalBar signed={progress.signed} goal={goal} label={`LTAs counted toward the ${bandYear} goal`} />
          <span className="kpi-sub">
            {progress.remaining > 0 && bandYear >= thisYear ? `${progress.remaining} to go. ` : ''}
            {paceText}
            {progress.offGoal > 0 && (
              <>
                {' '}
                <button type="button" className="link-btn" onClick={() => { setYear(String(bandYear)); setInGoal('no'); }}>
                  {progress.offGoal} more not in the goal
                </button>
              </>
            )}
          </span>
        </div>
        {(['active', 'expiring', 'expired'] as const).map((s) => (
          <button key={s} type="button" className={cx('kpi lta-count', `is-${s}`, status === s && 'is-on')} aria-pressed={status === s} onClick={() => setStatus(status === s ? 'all' : s)}>
            <span className="kpi-label">
              <span className="lta-dot" aria-hidden="true" />
              {s === 'active' ? 'Active' : s === 'expiring' ? 'Expiring soon' : 'Expired'}
            </span>
            <span className="kpi-value">{counts[s]}</span>
            <span className="kpi-sub">{s === 'active' ? 'Including LTAs with no end date' : s === 'expiring' ? `Ending within ${windowDays} days` : 'Past their expiration date'}</span>
          </button>
        ))}
      </section>

      <div className="filter-bar">
        <div className="search-box">
          <IconSearch size={17} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search supplier, part number, person" aria-label="Search LTAs" />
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
            { value: 'expiring', label: 'Expiring' },
            { value: 'expired', label: 'Expired' },
          ]}
        />
        <MultiSelect label="Person" options={peopleOptions} value={who} onChange={setWho} searchable />
        <Select size="sm" className="lta-year" label="Year made" minWidth={150} value={year} onChange={setYear} options={[{ value: 'all', label: 'All years' }, ...years.map((y) => ({ value: String(y), label: `Made in ${y}` }))]} />
        <Select
          size="sm"
          className="lta-year"
          label="Goal"
          minWidth={180}
          value={inGoal}
          onChange={setInGoal}
          options={[
            { value: 'all', label: 'All LTAs' },
            { value: 'yes', label: 'Counts toward goal' },
            { value: 'no', label: 'Not in goal' },
          ]}
        />
        {filtered && (
          <button type="button" className="link-btn" onClick={clear}>
            Clear filters
          </button>
        )}
      </div>

      {!agreements.length ? (
        <div className="panel">
          <EmptyState title="No LTAs yet" action={<Button variant="primary" icon={<IconPlus size={16} />} onClick={() => setEditor({ agreement: null })}>New LTA</Button>}>
            Track each long-term agreement here: the supplier, part numbers, who owns it and where the signed agreement is saved.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="sheet lta-sheet">
            <table className="sheet-table lta-table">
              <colgroup>
                <col style={{ width: 270 }} />
                <col style={{ width: 190 }} />
                <col style={{ width: 150 }} />
                <col style={{ width: 120 }} />
                <col style={{ width: 120 }} />
                <col style={{ width: 210 }} />
                <col style={{ width: 190 }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  {th('supplier', 'Supplier')}
                  <th>
                    <span className="th-static">Part numbers</span>
                  </th>
                  {th('owner', 'Owner')}
                  <th>
                    <span className="th-static">Collaborators</span>
                  </th>
                  {th('signed', 'Date made')}
                  {th('expires', 'Expires')}
                  <th>
                    <span className="th-static">Where saved</span>
                  </th>
                  <th>
                    <span className="th-static">Notes</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => (
                  <tr
                    key={a.id}
                    className={cx('lta-row', `is-${statusOf(a)}`)}
                    tabIndex={0}
                    onClick={() => setEditor({ agreement: a })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.target === e.currentTarget) setEditor({ agreement: a });
                    }}
                    aria-label={`${a.supplier} LTA, open to edit`}
                  >
                    <td title={a.supplier}>
                      <span className="lta-supplier">
                        <b>{a.supplier}</b>
                        {!countsTowardGoal(a) && <OffGoalChip />}
                        {a.source === 'seed' && <span className="sample-chip">Sample</span>}
                      </span>
                    </td>
                    <td>
                      <PartList parts={a.partNumbers} />
                    </td>
                    <td title={personName(a.owner, L.empById)}>
                      <PersonName person={a.owner} />
                    </td>
                    <td>
                      <PeopleStack people={a.collaborators} />
                    </td>
                    <td>{fmtDate(a.signedDate, true)}</td>
                    <td className="lta-expires">
                      {a.expiresDate ? <span>{fmtDate(a.expiresDate, true)}</span> : <span className="muted">No end date</span>}
                      {statusOf(a) !== 'active' && <LtaStatusPill a={a} size="sm" />}
                    </td>
                    <td>
                      <FileRef value={a.fileRef} />
                    </td>
                    <td className="muted" title={a.notes}>
                      {a.notes || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!list.length && (
              <div className="sheet-empty">
                No LTAs match.{' '}
                <button type="button" className="link-btn" onClick={clear}>
                  Clear filters
                </button>
              </div>
            )}
          </div>

          <ul className="lta-cards" aria-label="LTAs">
            {list.map((a) => (
              <li key={a.id}>
                <button type="button" className={cx('lta-card', `is-${statusOf(a)}`)} onClick={() => setEditor({ agreement: a })}>
                  <span className="lta-card-top">
                    <b>{a.supplier}</b>
                    <LtaStatusPill a={a} size="sm" />
                  </span>
                  <PartList parts={a.partNumbers} />
                  <span className="lta-card-people">
                    <PersonName person={a.owner} size={20} />
                    {a.collaborators.length > 0 && <PeopleStack people={a.collaborators} size={20} />}
                  </span>
                  <span className="muted small">
                    Made {fmtDate(a.signedDate, true)} · {a.expiresDate ? (statusOf(a) === 'expired' ? `Expired ${fmtDate(a.expiresDate, true)}` : statusOf(a) === 'expiring' ? endsIn(a.expiresDate, today) : `Ends ${fmtDate(a.expiresDate, true)}`) : 'No end date'}
                    {!countsTowardGoal(a) && ' · Not in goal'}
                    {a.source === 'seed' && ' · Sample'}
                  </span>
                </button>
                {a.fileRef && (
                  <span className="lta-card-file">
                    <FileRef value={a.fileRef} compact />
                  </span>
                )}
              </li>
            ))}
            {!list.length && (
              <li className="sheet-empty">
                No LTAs match.{' '}
                <button type="button" className="link-btn" onClick={clear}>
                  Clear filters
                </button>
              </li>
            )}
          </ul>

          <div className="sheet-foot">
            <span>
              {list.length} of {agreements.length} LTAs
            </span>
            <span className="muted lta-foot-right">
              {samples > 0 && (
                <>
                  {samples} are sample records.{' '}
                  <button type="button" className="link-btn" onClick={removeSamples}>
                    Remove samples
                  </button>
                  {' · '}
                </>
              )}
              <a className="link-btn" href="#/analytics?focus=lta" onClick={(e) => { e.preventDefault(); navigate('analytics', { focus: 'lta' }); }}>
                See LTA analytics
              </a>
            </span>
          </div>
        </>
      )}
      <LtaEditor open={!!editor} agreement={editor?.agreement ?? null} onClose={() => setEditor(null)} />
    </div>
  );
}

function PartList({ parts }: { parts: string[] }) {
  const shown = parts.slice(0, 1);
  return (
    <span className="part-list" title={parts.join('\n')}>
      {shown.map((p) => (
        <span key={p} className="part-chip mono">
          {p}
        </span>
      ))}
      {parts.length > shown.length && <span className="part-more">+{parts.length - shown.length}</span>}
    </span>
  );
}
