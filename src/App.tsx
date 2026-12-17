import { TooltipLayer } from './ui/Tooltip';
import { useEffect, useMemo, useRef, useState } from 'react';
import { searchCustom } from './domain/columns';
import { fmtDate } from './domain/dates';
import { useLookups } from './state/hooks';
import { setLocalUser, store, useData, useLocalUser, useStore } from './state/store';
import { dismissToast, getUI, openProposal, setUI, toast, useUI } from './state/ui';
import { IconPlus, IconSearch, IconUndo, IconX } from './ui/icons';
import { Button, CategoryChip, Modal, Portal, cx } from './ui/primitives';
import { ProposalDrawer } from './ui/ProposalDrawer';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { SlideIndicator, useSlideIndicator } from './ui/slide';
import { AddRefreshModal, NewActionModal } from './ui/NewActionModal';
import { TaskDrawer } from './ui/TaskDrawer';
import { RecordsDrawer } from './ui/RecordsDrawer';
import { DeleteDialog } from './ui/DeleteDialog';
import { Overview } from './pages/Overview';
import { Board } from './pages/Board';
import { Tracker } from './pages/Tracker';
import { Analytics } from './pages/Analytics';
import { Configuration } from './pages/Configuration';
import { About, currentVersion } from './pages/About';
import { Ltas } from './pages/Ltas';
import { Sources } from './pages/Sources';

/** `short` is the phone bottom-menu label (six items share a 375px-wide bar). */
const NAV: { key: string; label: string; short?: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'board', label: 'Action Item Board' },
  { key: 'tracker', label: 'Proposal Tracker', short: 'Tracker' },
  { key: 'ltas', label: 'Price agreements', short: 'Agreements' },
  { key: 'sources', label: 'Alternate sources', short: 'Sources' },
  { key: 'analytics', label: 'Analytics' },
  { key: 'config', label: 'Configuration', short: 'Config' },
  { key: 'about', label: 'About' },
];
/** Six labels don't fit a phone's bottom menu, so on phones About is a link at the end of each page and Alternate sources one on Price agreements. */
const BOTTOM_NAV = NAV.filter((n) => n.key !== 'about' && n.key !== 'sources');

export function App() {
  const ready = useStore((s) => s.ready);
  const route = useUI((s) => s.route);
  const page = route.path[0];
  const layerKey = useUI((s) => [s.drawerId, s.refreshFrom, !!s.records, !!s.newProposal, s.searchOpen].join());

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
      <TopBar page={page} />
      <main id="main" className="main" key={page}>
        <ErrorBoundary resetKey={`${route.path.join('/')}?${route.query}`}>
          {!ready ? (
            <div className="loading" role="status">
              <div className="loading-bar" />
              Loading data…
            </div>
          ) : page === 'board' ? (
            <Board />
          ) : page === 'tracker' ? (
            <Tracker />
          ) : page === 'analytics' ? (
            <Analytics />
          ) : page === 'config' ? (
            <Configuration />
          ) : page === 'ltas' ? (
            <Ltas />
          ) : page === 'sources' ? (
            <Sources />
          ) : page === 'about' ? (
            <About />
          ) : (
            <Overview />
          )}
        </ErrorBoundary>
      </main>
      {ready && page !== 'about' && <AboutLink />}
      <BottomNav page={page} />
      {ready && (
        <ErrorBoundary quiet resetKey={layerKey} onError={closeLayers}>
          <GlobalLayers />
        </ErrorBoundary>
      )}
      <Toasts />
      <TooltipLayer />
    </div>
  );
}

/** A drawer or dialog that can't be drawn is closed, so the next one opens normally. */
function closeLayers() {
  const { drawerId, records, newProposal, refreshFrom, searchOpen } = getUI();
  if (!drawerId && !records && !newProposal && !refreshFrom && !searchOpen) return;
  setUI({ drawerId: null, records: null, newProposal: null, refreshFrom: null, searchOpen: false });
  toast('That could not be opened. Your data is still saved.');
}

/** Shown under the page on narrow screens, where the top menu has no room for About. */
function AboutLink() {
  const notes = useData((d) => d.settings.updateNotes);
  const version = currentVersion(notes);
  return (
    <footer className="about-link">
      <a href="#/about">About{version && ` · ${version}`}</a>
    </footer>
  );
}

/**
 * Phone navigation. Rendered at the app root (not inside the sticky header): on iOS a fixed bar
 * nested in a sticky one jitters and flickers while scrolling.
 */
function BottomNav({ page }: { page: string }) {
  const slide = useSlideIndicator<HTMLElement>(page);
  return (
    <nav ref={slide.ref} className="bottom-nav" aria-label="Primary">
      <SlideIndicator box={slide.box} animate={slide.animate} variant="underline" inset={14} className="bottom-nav-underline" />
      {BOTTOM_NAV.map((n) => (
        <a key={n.key} href={`#/${n.key}`} className={cx('bottom-link', page === n.key && 'is-active')} data-active={page === n.key} aria-current={page === n.key ? 'page' : undefined}>
          {n.short ?? n.label}
        </a>
      ))}
    </nav>
  );
}

function TopBar({ page }: { page: string }) {
  const navSlide = useSlideIndicator<HTMLElement>(page);
  const saveState = useStore((s) => s.saveState);
  const canUndo = useStore((s) => s.canUndo);
  const live = useStore((s) => s.live);
  const online = useStore((s) => s.online);
  const fallbackUser = useData((d) => d.settings.simulatedUser);
  const localUser = useLocalUser();
  const user = localUser || fallbackUser;
  const liveTip =
    live === 'live'
      ? `Live: changes appear for everyone instantly${online > 1 ? ` · ${online} people online` : ''}`
      : live === 'connecting'
        ? 'Connecting to the shared workspace…'
        : live === 'offline'
          ? 'Offline: changes are kept on this device and sent when the connection returns'
          : saveState === 'error'
            ? 'Could not save to this browser'
            : 'Saved in this browser';
  return (
    <header className="topbar">
      <a className="brand" href="#/overview" aria-label="B&P Proposal Tracker — Overview">
        <img className="brand-logo" src={`${import.meta.env.BASE_URL}brand/jf-concept-mark.png`} alt="" width={36} height={36} />
        <span className="brand-words">
          <span className="brand-text">B&amp;P Proposal Tracker</span>
          <span className="brand-sub">JF Concept</span>
        </span>
      </a>
      <nav ref={navSlide.ref} className="primary-nav top-nav" aria-label="Primary">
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
        {live === 'local' ? (
          <span className={cx('save-dot', `is-${saveState}`)} data-tip={liveTip} aria-label={saveState === 'saving' ? 'Saving' : saveState === 'error' ? 'Save failed' : 'Saved locally'} role="status" />
        ) : (
          <span className={cx('live-pill', `is-${live}`)} data-tip={liveTip} role="status" aria-label={liveTip}>
            <span className="live-dot" aria-hidden="true" />
            <span className="live-text">{live === 'live' ? (online > 1 ? `${online} online` : 'Live') : live === 'offline' ? 'Offline' : 'Connecting'}</span>
          </span>
        )}
        <Button variant="primary" icon={<IconPlus size={17} />} onClick={() => setUI({ newProposal: {} })}>
          New Action
        </Button>
        <button type="button" className="user-chip" onClick={() => setUI({ identityOpen: true })} data-tip="Your name on notes and activity (not a login)">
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
      <ProposalDrawer id={drawerId?.startsWith('task-') ? null : drawerId} />
      <TaskDrawer id={drawerId?.startsWith('task-') ? drawerId : null} />
      <NewActionModal open={!!np} preset={np ?? {}} onClose={() => setUI({ newProposal: null })} />
      <AddRefreshModal proposalId={refreshFrom} onClose={() => setUI({ refreshFrom: null })} />
      {searchOpen && <GlobalSearch onClose={() => setUI({ searchOpen: false })} />}
      <DeleteDialog />
      <IdentityModal />
    </>
  );
}

/** Asks once per browser who is using it, so notes and activity carry the right name. */
function IdentityModal() {
  const L = useLookups();
  const live = useStore((s) => s.live);
  const localUser = useLocalUser();
  const open = useUI((s) => s.identityOpen);
  const [other, setOther] = useState('');
  // First visit to the shared workspace: ask once.
  useEffect(() => {
    if (live !== 'local' && !localUser) setUI({ identityOpen: true });
  }, [live, localUser]);
  const choose = (name: string) => {
    if (!name.trim()) return;
    setLocalUser(name);
    setUI({ identityOpen: false });
    toast(`Notes and activity from this browser will show ${name.trim()}`);
  };
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!localUser) setLocalUser('Guest');
        setUI({ identityOpen: false });
      }}
      title="Who's using this browser?"
      width={480}
    >
      <div className="stack-lg">
        <p className="muted">Your name goes on the notes and activity you add, so teammates know who changed what. This isn't a login, and you can change it any time.</p>
        <div className="emp-choice">
          {L.activeEmployees.map((e) => (
            <button key={e.id} type="button" className={cx('emp-option', localUser === e.displayName && 'is-on')} style={{ ['--emp' as string]: e.color }} onClick={() => choose(e.displayName)}>
              {e.displayName}
            </button>
          ))}
        </div>
        <form
          className="identity-other"
          onSubmit={(e) => {
            e.preventDefault();
            choose(other);
          }}
        >
          <input className="input" value={other} onChange={(e) => setOther(e.target.value)} placeholder="Someone else? Type your name" aria-label="Your name" />
          <Button type="submit" disabled={!other.trim()}>
            Use this name
          </Button>
        </form>
      </div>
    </Modal>
  );
}

function GlobalSearch({ onClose }: { onClose: () => void }) {
  const customCols = useData((d) => d.settings.customColumns);
  const proposals = useData((d) => d.proposals);
  const L = useLookups();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return proposals.filter((p) => p.status === 'active').sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9')).slice(0, 8);
    return proposals
      .filter((p) => p.bpNumber.toLowerCase().includes(s) || p.partNumber.toLowerCase().includes(s) || p.notes.some((n) => n.text.toLowerCase().includes(s)) || searchCustom(p.custom, customCols, s))
      .sort((a, b) => (a.status === b.status ? (b.kickoffDate ?? '').localeCompare(a.kickoffDate ?? '') : a.status === 'active' ? -1 : 1))
      .slice(0, 12);
  }, [q, proposals, customCols]);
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
