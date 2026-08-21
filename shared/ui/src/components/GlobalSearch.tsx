import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { SearchResultDto } from '../../../types/src/index';
import { api } from '../api';
import { useAuth, usePortal } from '../auth';
import { Icon, type IconName } from '../icons';

const TYPE_META: Record<SearchResultDto['type'], { icon: IconName; label: string }> = {
  project: { icon: 'briefcase', label: 'Projects' },
  task: { icon: 'tasks', label: 'Tasks' },
  person: { icon: 'users', label: 'People' },
  lead: { icon: 'trending', label: 'Leads' },
};

const ORDER: SearchResultDto['type'][] = ['project', 'task', 'person', 'lead'];

/**
 * Topbar search across projects, tasks, people and leads.
 *
 * The API decides what this user may find; this only routes the hit. Where a
 * portal has no detail page for a type, the link carries the id as a query
 * param and the destination page opens the matching drawer.
 */
export function GlobalSearch() {
  const navigate = useNavigate();
  const { basePath } = usePortal();
  const { user } = useAuth();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SearchResultDto[] | null>(null);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // Managers and the CEO get the full pages; members get their own screens.
  const isManagerLike = user?.role === 'SUPER_ADMIN' || user?.role === 'MANAGER';

  const hrefFor = (r: SearchResultDto): string => {
    switch (r.type) {
      case 'project':
        return isManagerLike
          ? `${basePath}/projects/${r.id}`
          : `${basePath}/projects?project=${r.id}`;
      case 'task':
        return `${basePath}/tasks?task=${r.id}`;
      case 'person':
        return isManagerLike ? `${basePath}/employees?member=${r.id}` : `${basePath}/team`;
      case 'lead':
        return `${basePath}/sales?lead=${r.id}`;
    }
  };

  // Debounced: one request after typing settles, not one per keystroke.
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setItems(null);
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(() => {
      api
        .get<{ items: SearchResultDto[] }>(`/search?q=${encodeURIComponent(term)}`)
        .then((r) => {
          if (!cancelled) setItems(r.items);
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [q]);

  // Clicking anywhere else closes the panel.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const go = (r: SearchResultDto) => {
    setOpen(false);
    setQ('');
    setItems(null);
    navigate(hrefFor(r));
  };

  const grouped = ORDER.map((type) => ({
    type,
    rows: (items ?? []).filter((i) => i.type === type),
  })).filter((g) => g.rows.length > 0);

  return (
    <div className="search-box global-search" ref={boxRef}>
      <Icon name="search" size={18} />
      <input
        type="search"
        placeholder="Search projects, tasks, or team members…"
        aria-label="Search"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'Enter' && grouped[0]) go(grouped[0].rows[0]);
        }}
      />
      {open && q.trim().length >= 2 && (
        <div className="search-panel">
          {items === null ? (
            <div className="search-empty">Searching…</div>
          ) : grouped.length === 0 ? (
            <div className="search-empty">
              Nothing matches “{q.trim()}” in what you can see.
            </div>
          ) : (
            grouped.map((g) => (
              <div key={g.type}>
                <div className="search-group">{TYPE_META[g.type].label}</div>
                {g.rows.map((r) => (
                  <button
                    key={`${r.type}-${r.id}`}
                    type="button"
                    className="search-hit"
                    onClick={() => go(r)}
                  >
                    <Icon name={TYPE_META[r.type].icon} size={16} />
                    <span style={{ minWidth: 0 }}>
                      <span className="search-hit-title">{r.title}</span>
                      {r.subtitle && <span className="search-hit-sub">{r.subtitle}</span>}
                    </span>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
