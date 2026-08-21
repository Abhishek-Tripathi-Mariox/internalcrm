import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons';

export function Spinner() {
  return <div className="spinner" role="status" aria-label="Loading" />;
}

export function FullPageLoader() {
  return (
    <div className="full-page-center">
      <Spinner />
    </div>
  );
}

export function LoadingBlock() {
  return (
    <div className="state-block">
      <Spinner />
      <p>Loading…</p>
    </div>
  );
}

export function EmptyState({
  icon = 'inbox',
  title,
  message,
  action,
}: {
  icon?: IconName;
  title: string;
  message?: string;
  action?: ReactNode;
}) {
  return (
    <div className="state-block">
      <div className="state-icon">
        <Icon name={icon} />
      </div>
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state-block">
      <div className="state-icon" style={{ background: 'var(--bad-soft)', color: 'var(--bad)' }}>
        <Icon name="close" />
      </div>
      <h3>Something went wrong</h3>
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
