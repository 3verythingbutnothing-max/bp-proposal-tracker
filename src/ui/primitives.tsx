import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { Category, Employee, Tag, Tier, TierCode } from '../domain/types';
import { IconCheck, IconChevronDown, IconSearch, IconX } from './icons';
import { SlideIndicator, useSlideIndicator } from './slide';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

/* ───────────── Buttons ───────────── */

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
};

export function Button({ variant = 'secondary', size = 'md', icon, className, children, type = 'button', ...rest }: BtnProps) {
  return (
    <button type={type} className={cx('btn', `btn-${variant}`, `btn-${size}`, !children && 'btn-icon', className)} {...rest}>
      {icon}
      {children != null && <span>{children}</span>}
    </button>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={cx('icon-btn', className)} aria-label={label} data-tip={label} {...rest}>
      {children}
    </button>
  );
}

/* ───────────── Identity atoms ───────────── */

export function Avatar({ employee, size = 28, onClick, ring }: { employee?: Employee; size?: number; onClick?: () => void; ring?: boolean }) {
  const style = { width: size, height: size, background: employee?.color ?? '#9aa3ae', fontSize: Math.round(size * 0.38) };
  const content = employee?.initials || '?';
  if (onClick) {
    return (
      <button type="button" className={cx('avatar', ring && 'avatar-ring')} style={style} onClick={onClick} aria-label={`${employee?.displayName ?? 'Employee'} settings`}>
        {content}
      </button>
    );
  }
  return (
    <span className={cx('avatar', ring && 'avatar-ring')} style={style} aria-hidden="true">
      {content}
    </span>
  );
}

export function EmployeeName({ employee, size = 22 }: { employee?: Employee; size?: number }) {
  return (
    <span className="emp-name">
      <Avatar employee={employee} size={size} />
      <span>{employee?.displayName ?? 'Unassigned'}</span>
    </span>
  );
}

export function TagChip({ tag, onRemove }: { tag: Tag; onRemove?: () => void }) {
  return (
    <span className="tag" style={{ ['--tag' as string]: tag.color }}>
      <span className="tag-dot" />
      {tag.name}
      {onRemove && (
        <button type="button" className="tag-x" onClick={onRemove} aria-label={`Remove ${tag.name}`}>
          <IconX size={12} />
        </button>
      )}
    </span>
  );
}

export function CategoryChip({ category, compact }: { category?: Category; compact?: boolean }) {
  if (!category) return null;
  return (
    <span className={cx('cat-chip', compact && 'cat-chip-compact')} style={{ ['--cat' as string]: category.color }}>
      <span className="cat-swatch" />
      {category.name}
    </span>
  );
}

export function TierBadge({ tier, tiers, showLabel, incomplete }: { tier: TierCode | null; tiers: Tier[]; showLabel?: boolean; incomplete?: boolean }) {
  if (!tier) {
    return incomplete ? <span className="tier tier-none" title="Complexity assessment incomplete">Unscored</span> : null;
  }
  const t = tiers.find((x) => x.code === tier);
  return (
    <span className="tier" style={{ ['--tier' as string]: t?.color ?? '#888' }} title={t ? `${t.code} — ${t.label}` : tier}>
      <span className="tier-code">{tier}</span>
      {showLabel && t && <span className="tier-label">{t.label}</span>}
    </span>
  );
}

/* ───────────── Layering: portal, modal, drawer, popover ───────────── */

export function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

function useEscape(onEscape: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onEscape();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onEscape, active]);
}

/** Keeps focus inside a dialog and restores it on close. */
function useFocusTrap(ref: React.RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('input, select, textarea, button:not([disabled])');
    setTimeout(() => first?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !el) return;
      const f = [...el.querySelectorAll<HTMLElement>('a, button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => n.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        e.preventDefault();
        f[0].focus();
      }
    };
    el?.addEventListener('keydown', onKey);
    return () => {
      el?.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [active, ref]);
}

/** Mount/unmount with exit animation. */
function usePresence(open: boolean, ms = 200) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
    } else if (mounted) {
      setClosing(true);
      const t = setTimeout(() => {
        setMounted(false);
        setClosing(false);
      }, ms);
      return () => clearTimeout(t);
    }
  }, [open, mounted, ms]);
  return { mounted, closing };
}

export function Modal({ open, onClose, title, children, footer, width = 620 }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; width?: number }) {
  const { mounted, closing } = usePresence(open);
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useFocusTrap(ref, open);
  const titleId = useId();
  if (!mounted) return null;
  return (
    <Portal>
      <div className={cx('overlay', closing && 'is-closing')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ width: '100%', maxWidth: width }}>
          <header className="modal-head">
            <h2 id={titleId}>{title}</h2>
            <IconButton label="Close" onClick={onClose}>
              <IconX />
            </IconButton>
          </header>
          <div className="modal-body">{children}</div>
          {footer && <footer className="modal-foot">{footer}</footer>}
        </div>
      </div>
    </Portal>
  );
}

export function Drawer({ open, onClose, children, width = 680, label }: { open: boolean; onClose: () => void; children: ReactNode; width?: number; label: string }) {
  const { mounted, closing } = usePresence(open, 240);
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useFocusTrap(ref, open);
  if (!mounted) return null;
  return (
    <Portal>
      <div className={cx('drawer-scrim', closing && 'is-closing')} onMouseDown={onClose} />
      <aside ref={ref} className={cx('drawer', closing && 'is-closing')} style={{ width }} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </aside>
    </Portal>
  );
}

/** Anchored popover. Positions below the anchor and flips when there is no room. */
export function Popover({
  anchor,
  open,
  onClose,
  children,
  align = 'start',
  width,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  align?: 'start' | 'end';
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useEscape(onClose, open);
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth ?? width ?? 260;
      const h = el?.offsetHeight ?? 200;
      let left = align === 'end' ? r.right - w : r.left;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      let top = r.bottom + 6;
      if (top + h > window.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
      setPos({ top, left });
    };
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor, align, width]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      onClose();
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open, onClose, anchor]);
  if (!open) return null;
  return (
    <Portal>
      <div ref={ref} className="popover" style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }} role="dialog">
        {children}
      </div>
    </Portal>
  );
}

export function usePopover() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = !!anchor;
  const toggle = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const t = e.currentTarget;
    setAnchor((a) => (a ? null : t));
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  return { anchor, open, toggle, close };
}

/* ───────────── Selection controls ───────────── */

export interface Option<T extends string = string> {
  value: T;
  label: string;
  color?: string;
  hint?: string;
}

/** Filter dropdown with search and multi-select; empty selection = all. */
export function MultiSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  searchable,
  allLabel = 'All',
  width = 260,
}: {
  label: string;
  options: Option<T>[];
  value: T[];
  onChange: (v: T[]) => void;
  searchable?: boolean;
  allLabel?: string;
  width?: number;
}) {
  const pop = usePopover();
  const [q, setQ] = useState('');
  const shown = options.filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase()));
  const summary =
    value.length === 0 ? allLabel : value.length === 1 ? options.find((o) => o.value === value[0])?.label ?? '1 selected' : `${value.length} selected`;
  const toggle = (v: T) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <>
      <button type="button" className={cx('filter-btn', value.length > 0 && 'is-active')} onClick={pop.toggle} aria-haspopup="listbox" aria-expanded={pop.open}>
        <span className="filter-label">{label}</span>
        <span className="filter-value">{summary}</span>
        <IconChevronDown size={16} />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={width}>
        {searchable && (
          <div className="pop-search">
            <IconSearch size={16} />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label}`} />
          </div>
        )}
        <div className="option-list" role="listbox" aria-multiselectable="true">
          {shown.map((o) => {
            const on = value.includes(o.value);
            return (
              <button type="button" key={o.value} role="option" aria-selected={on} className={cx('option', on && 'is-on')} onClick={() => toggle(o.value)}>
                <span className="check-box">{on && <IconCheck size={13} />}</span>
                {o.color && <span className="opt-swatch" style={{ background: o.color }} />}
                <span className="opt-label">{o.label}</span>
                {o.hint && <span className="opt-hint">{o.hint}</span>}
              </button>
            );
          })}
          {!shown.length && <div className="option-empty">No matches</div>}
        </div>
        {value.length > 0 && (
          <div className="pop-foot">
            <button type="button" className="link-btn" onClick={() => onChange([])}>
              Clear
            </button>
          </div>
        )}
      </Popover>
    </>
  );
}

/** Single-choice dropdown styled like MultiSelect (used for Due and Sort filters). */
export function SingleSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  defaultValue,
  icon,
  width = 240,
}: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  /** The "no filter" value; anything else highlights the button. */
  defaultValue: T;
  icon?: ReactNode;
  width?: number;
}) {
  const pop = usePopover();
  const current = options.find((o) => o.value === value);
  return (
    <>
      <button type="button" className={cx('filter-btn', value !== defaultValue && 'is-active')} onClick={pop.toggle} aria-haspopup="listbox" aria-expanded={pop.open}>
        {icon}
        <span className="filter-label">{label}</span>
        <span className="filter-value">{current?.label ?? ''}</span>
        <IconChevronDown size={16} />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} width={width}>
        <div className="option-list" role="listbox" aria-label={label}>
          {options.map((o) => {
            const on = o.value === value;
            return (
              <button
                type="button"
                key={o.value}
                role="option"
                aria-selected={on}
                className={cx('option option-single', on && 'is-on')}
                onClick={() => {
                  onChange(o.value);
                  pop.close();
                }}
              >
                <span className="radio-dot" aria-hidden="true" />
                {o.color && <span className="opt-swatch" style={{ background: o.color }} />}
                <span className="opt-label">{o.label}</span>
                {o.hint && <span className="opt-hint">{o.hint}</span>}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label, size = 'md' }: { options: Option<T>[]; value: T; onChange: (v: T) => void; label: string; size?: 'sm' | 'md' }) {
  const slide = useSlideIndicator<HTMLDivElement>(value);
  return (
    <div ref={slide.ref} className={cx('segmented', size === 'sm' && 'segmented-sm')} role="radiogroup" aria-label={label}>
      <SlideIndicator box={slide.box} animate={slide.animate} className="seg-thumb" />
      {options.map((o) => (
        <button type="button" key={o.value} role="radio" aria-checked={value === o.value} data-active={value === o.value} className={cx('seg', value === o.value && 'is-on')} onClick={() => onChange(o.value)}>
          {o.color && <span className="opt-swatch" style={{ background: o.color }} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * After a completion the next card slides up under the pointer; hide the hover preview until the
 * pointer actually moves, so that card never looks already checked.
 */
function suppressCheckHover() {
  document.body.classList.add('suppress-check-hover');
  const clear = () => document.body.classList.remove('suppress-check-hover');
  // Ignore the tiny movements that come with the click itself.
  setTimeout(() => window.addEventListener('pointermove', clear, { once: true }), 400);
}

export function CompleteCheck({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={cx('complete-check', checked && 'is-checked')}
      onClick={(e) => {
        e.stopPropagation();
        if (!checked) suppressCheckHover();
        onChange();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <IconCheck size={14} />
    </button>
  );
}

export function Checkbox({ checked, onChange, label, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label: string; indeterminate?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" className="cb" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} onClick={(e) => e.stopPropagation()} />;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span>{label}</span>
    </label>
  );
}

export function Field({ label, children, hint, required, span }: { label: string; children: ReactNode; hint?: ReactNode; required?: boolean; span?: 1 | 2 }) {
  return (
    <label className={cx('field', span === 2 && 'field-span')}>
      <span className="field-label">
        {label}
        {required && <span className="req" aria-hidden="true"> *</span>}
      </span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
      {action}
    </div>
  );
}

export function ColorPicker({ value, onChange, swatches }: { value: string; onChange: (c: string) => void; swatches: string[] }) {
  return (
    <div className="color-picker">
      <div className="swatches" role="radiogroup" aria-label="Colour">
        {swatches.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={c.toLowerCase() === value.toLowerCase()}
            aria-label={c}
            className={cx('swatch', c.toLowerCase() === value.toLowerCase() && 'is-on')}
            style={{ background: c }}
            onClick={() => onChange(c)}
          />
        ))}
      </div>
      <label className="custom-color">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Custom colour" />
        <span className="mono">{value.toUpperCase()}</span>
      </label>
    </div>
  );
}
