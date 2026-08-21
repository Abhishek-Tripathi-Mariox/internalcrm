import { useEffect, type ReactNode } from 'react';
import { Icon } from '../icons';

/**
 * Reusable centred modal: header with a close button, scrolling body, and a
 * fixed footer for actions. Used for every create/edit/detail flow.
 *
 * The panel sits inside the overlay so that clicking the backdrop closes it
 * while a click on the panel itself does not — same structure as ConfirmDialog.
 */
export function Drawer({
  open,
  title,
  onClose,
  footer,
  children,
  wide = false,
  extraWide = false,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  /** Wider variant for larger forms (e.g. New Project, lead details). */
  wide?: boolean;
  /** Widest variant, for a month-wide table rather than a form. */
  extraWide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div className="drawer-overlay" onClick={onClose}>
        <aside
          className={`drawer${extraWide ? ' extra-wide' : wide ? ' wide' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="drawer-header">
            <h2>{title}</h2>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <Icon name="close" />
            </button>
          </div>
          <div className="drawer-body">{children}</div>
          {footer && <div className="drawer-footer">{footer}</div>}
        </aside>
      </div>
    </>
  );
}
