import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../icons';

export interface SearchOption {
  value: string;
  label: string;
  /** Muted second line, shown only in the open list — what tells two people
   *  with the same name apart without cluttering the closed field. */
  hint?: string;
  /** Extra text the filter matches on but never shows (codes, emails). */
  keywords?: string;
}

/**
 * A select you can type into.
 *
 * A native `<select>` cannot be searched, which is fine for five options and
 * useless at fifty — you end up scrolling a list looking for a name you
 * already know. This keeps the shape of a select and adds a filter.
 */
export function SearchSelect({
  id,
  options,
  value,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Type to search…',
  required = false,
  disabled = false,
  emptyText = 'Nothing matches that.',
}: {
  id?: string;
  options: SearchOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  required?: boolean;
  disabled?: boolean;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value) ?? null;

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) =>
      [o.label, o.hint ?? '', o.keywords ?? ''].join(' ').toLowerCase().includes(q),
    );
  }, [options, query]);

  // Reopening starts clean, and the highlight starts on whatever is selected.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    inputRef.current?.focus();
  }, [open, options, value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Keep the highlighted row in view while arrowing through a long list.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active, matches.length]);

  const pick = (option: SearchOption) => {
    onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActive((i) => {
        const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
        return (next + matches.length) % Math.max(1, matches.length);
      });
    } else if (e.key === 'Enter') {
      if (open && matches[active]) {
        e.preventDefault();
        pick(matches[active]);
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className="ss-wrap" ref={wrapRef}>
      {/* Opt-in only: a hidden native input carries `required` so a plain form
          validates as it would with a select. Browsers can refuse to focus an
          invisible control, so a form with its own submit check should use
          that instead — see the follow-up scheduler. */}
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          className="ss-validity"
          value={value}
          required
          onChange={() => undefined}
        />
      )}
      <button
        type="button"
        id={id}
        className={`select ss-field${open ? ' open' : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKeyDown}
      >
        <span className={selected ? '' : 'muted'}>{selected?.label ?? placeholder}</span>
        <Icon name="chevron-right" size={15} />
      </button>

      {open && (
        <div className="ss-panel">
          <div className="ss-search">
            <Icon name="search" size={15} />
            <input
              ref={inputRef}
              className="input"
              placeholder={searchPlaceholder}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div className="ss-list" role="listbox" ref={listRef}>
            {matches.length === 0 ? (
              <div className="ss-empty">{emptyText}</div>
            ) : (
              matches.map((o, i) => (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  data-active={i === active}
                  className={`ss-opt${i === active ? ' active' : ''}${
                    o.value === value ? ' chosen' : ''
                  }`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o)}
                >
                  <span className="ss-opt-label">{o.label}</span>
                  {o.hint && <span className="ss-opt-hint">{o.hint}</span>}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
