import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtDate } from './domain/dates';
import { useLookups } from './state/hooks';
import { store, useData, useStore } from './state/store';
import { dismissToast, navigate, openProposal, setUI, toast, useUI } from './state/ui';
import { IconPlus, IconSearch, IconUndo, IconX } from './ui/icons';
import { Button, CategoryChip, Modal, Portal, cx } from './ui/primitives';
import { ProposalDrawer } from './ui/ProposalDrawer';
import { SlideIndicator, useSlideIndicator } from './ui/slide';
import { NewProposalModal, RefreshModal } from './ui/NewProposalModal';
import { RecordsDrawer } from './ui/RecordsDrawer';
import { Overview } from './pages/Overview';
import { Board } from './pages/Board';
import { Tracker } from './pages/Tracker';
import { Analytics } from './pages/Analytics';
import { Configuration } from './pages/Configuration';

const NAV = [
  { key: 'overview', label: 'Overview' },
  { key: 'board', label: 'Action Item Board' },
  { key: 'tracker', label: 'Proposal Tracker' },
  { key: 'analytics', label: 'Analytics' },
  { key: 'config', label: 'Configuration' },
];

export function App() {
  const ready = useStore((s) => s.ready);
  const route = useUI((s) => s.route);
  const page = route.path[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = /INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setUI({ searchOpen: true });
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing && !e.shiftKey) {
        const label = store.undo();
        if (label) toast(`Undid: ${label}`);
      } else if (!typing && e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setUI({ newProposal: {} });
      } else if (!typing && e.key === '/') {
        e.preventDefault();
        setUI({ searchOpen: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
    const name = NAV.find((n) => n.key === page)?.label;
    document.title = name ? `${name} · B&P Proposal Tracker` : 'B&P Proposal Tracker';
  }, [page]);

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <DemoBanner />
      <TopBar page={page} />
      <main id="main" className="main" key={page}>
        {!ready ? (
          <div className="loading" role="status">
            <div className="loading-bar" />
            Loading demonstration data…
          </div>
        ) : page === 'board' ? (
          <Board />
        ) : page === 'tracker' ? (
          <Tracker />
        ) : page === 'analytics' ? (
          <Analytics />
        ) : page === 'config' ? (
          <Configuration />
        ) : (
          <Overview />
        )}
      </main>
      {ready && <GlobalLayers />}
      <Toasts />
    </div>
  );
}

function DemoBanner() {
  const open = useUI((s) => s.disclaimerOpen);
  return (
    <>
      <div className="demo-banner" role="note">
        <strong>DEMONSTRATION ONLY — SYNTHETIC SAMPLE DATA</strong>
        <span className="demo-banner-text">Not an officially deployed Leonardo DRS system. All records are fictional.</span>
        <button type="button" className="demo-banner-link" onClick={() => setUI({ disclaimerOpen: true })}>
          Details
        </button>
      </div>
      <Modal open={open} onClose={() => setUI({ disclaimerOpen: false })} title="Demonstration only — synthetic sample data" width={560}>
        <div className="prose">
          <p>This application contains synthetic demonstration data and is not an officially deployed Leonardo DRS system. It is not approved, deployed, or endorsed by Leonardo DRS.</p>
          <p>All proposal records, B&P numbers, part numbers, performance metrics, assignments, and associated business information are fictional and intended solely to demonstrate potential functionality.</p>
          <p>Data is stored only in this browser (IndexedDB). It is not shared with other users or sent to any server. The simulated user name used for notes is not an authenticated identity.</p>
          <p>This is a temporary website, built to fit more easily into our current workflow while the full ISC Hub is still being finished, launched, and connected to the data marts.</p>
          <p className="disclaimer-contact">
            <strong>
              Please reach out to me with any questions or concerns: <a href="mailto:joshua.faulkner@drs.com">joshua.faulkner@drs.com</a>
            </strong>
          </p>
        </div>
      </Modal>
    </>
  );
}

function TopBar({ page }: { page: string }) {
  const navSlide = useSlideIndicator<HTMLElement>(page);
  const saveState = useStore((s) => s.saveState);
  const canUndo = useStore((s) => s.canUndo);
  const user = useData((d) => d.settings.simulatedUser);
  return (
    <header className="topbar">
      <a className="brand" href="#/overview" aria-label="B&P Proposal Tracker — Overview">
        <img className="brand-logo" src={`${import.meta.env.BASE_URL}brand/jf-concept-mark.png`} alt="" width={36} height={36} />
        <span className="brand-words">
          <span className="brand-text">B&amp;P Proposal Tracker</span>
          <span className="brand-sub">JF Concept</span>
        </span>
      </a>
      <nav ref={navSlide.ref} className="primary-nav" aria-label="Primary">
        <SlideIndicator box={navSlide.box} animate={navSlide.animate} variant="underline" inset={12} className="nav-underline" />
        {NAV.map((n) => (
          <a key={n.key} href={`#/${n.key}`} className={cx('nav-link', page === n.key && 'is-active')} data-active={page === n.key} aria-current={page === n.key ? 'page' : undefined}>
            {n.label}
          </a>
        ))}
      </nav>
      <div className="topbar-actions">
        <button type="button" className="search-trigger" onClick={() => setUI({ searchOpen: true })} aria-label="Search proposals">
          <IconSearch size={16} />
          <span>Search B&P, part, notes</span>
          <kbd>⌘K</kbd>
        </button>
        <button
          type="button"
          className="top-icon"
          disabled={!canUndo}
          onClick={() => {
            const l = store.undo();
            if (l) toast(`Undid: ${l}`);
          }}
          aria-label="Undo last change"
          data-tip="Undo (⌘Z)"
        >
          <IconUndo size={18} />
        </button>
        <span className={cx('save-dot', `is-${saveState}`)} data-tip={saveState === 'error' ? 'Could not save to this browser' : 'Saved in this browser'} aria-label={saveState === 'saving' ? 'Saving' : saveState === 'error' ? 'Save failed' : 'Saved locally'} role="status" />
        <Button variant="primary" icon={<IconPlus size={17} />} onClick={() => setUI({ newProposal: {} })}>
          New Proposal
        </Button>
        <button type="button" className="user-chip" onClick={() => navigate('config', { section: 'analytics' })} data-tip="Simulated demo user (not authenticated)">
          <span className="user-avatar">{user.slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{user}</span>
        </button>
      </div>
    </header>
  );
}

function GlobalLayers() {
  const drawerId = useUI((s) => s.drawerId);
  const records = useUI((s) => s.records);
  const np = useUI((s) => s.newProposal);
  const refreshFrom = useUI((s) => s.refreshFrom);
  const searchOpen = useUI((s) => s.searchOpen);
  return (
    <>
      <RecordsDrawer view={records} onClose={() => setUI({ records: null })} />
      <ProposalDrawer id={drawerId} />
      <NewProposalModal open={!!np} preset={np ?? {}} onClose={() => setUI({ newProposal: null })} />
      <RefreshModal originalId={refreshFrom} onClose={() => setUI({ refreshFrom: null })} />
      {searchOpen && <GlobalSearch onClose={() => setUI({ searchOpen: false })} />}
    </>
  );
}

function GlobalSearch({ onClose }: { onClose: () => void }) {
  const proposals = useData((d) => d.proposals);
  const L = useLookups();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return proposals.filter((p) => p.status === 'active').sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9')).slice(0, 8);
    return proposals
      .filter((p) => p.bpNumber.toLowerCase().includes(s) || p.partNumber.toLowerCase().includes(s) || p.notes.some((n) => n.text.toLowerCase().includes(s)))
      .sort((a, b) => (a.status === b.status ? (b.kickoffDate ?? '').localeCompare(a.kickoffDate ?? '') : a.status === 'active' ? -1 : 1))
      .slice(0, 12);
  }, [q, proposals]);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setIdx(0), [q]);
  const choose = (id: string) => {
    onClose();
    openProposal(id);
  };
  return (
    <Portal>
      <div className="overlay overlay-top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="search-panel" role="dialog" aria-modal="true" aria-label="Search proposals">
          <div className="search-input">
            <IconSearch size={20} />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search by B&P number, part number, or note text"
              aria-label="Search proposals"
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose();
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setIdx((i) => Math.min(results.length - 1, i + 1));
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setIdx((i) => Math.max(0, i - 1));
                }
                if (e.key === 'Enter' && results[idx]) choose(results[idx].id);
              }}
            />
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close search">
              <IconX />
            </button>
          </div>
          <div className="search-section">{q ? `${results.length} result${results.length === 1 ? '' : 's'}` : 'Next due'}</div>
          <ul className="search-results" role="listbox">
            {results.map((p, i) => {
              const note = q && p.notes.find((n) => n.text.toLowerCase().includes(q.toLowerCase()));
              return (
                <li key={p.id}>
                  <button type="button" role="option" aria-selected={i === idx} className={cx('search-row', i === idx && 'is-on')} onMouseEnter={() => setIdx(i)} onClick={() => choose(p.id)}>
                    <span className="mono strong">{p.bpNumber}</span>
                    {p.isRefresh && <span className="mini-flag">Refresh</span>}
                    <CategoryChip category={L.catById.get(p.category)} compact />
                    <span className="search-meta">{p.partNumber}</span>
                    <span className="search-meta">{L.empById.get(p.assigneeId)?.displayName}</span>
                    <span className="search-meta right">{p.status === 'completed' ? `Completed ${fmtDate(p.completedDate)}` : `Due ${fmtDate(p.dueDate)}`}</span>
                    {note && <span className="search-note">“{note.text}”</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Portal>
  );
}

function Toasts() {
  const toasts = useUI((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', t.tone && `toast-${t.tone}`)}>
          <span>{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="toast-x" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            <IconX size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
