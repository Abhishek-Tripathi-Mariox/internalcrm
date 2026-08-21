import type { ReactNode } from 'react';

export function PageHeader({
  title,
  subtitle,
  actions,
  chips,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  chips?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <div className="subtitle">{subtitle}</div>}
        {chips && <div className="welcome-chips">{chips}</div>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
