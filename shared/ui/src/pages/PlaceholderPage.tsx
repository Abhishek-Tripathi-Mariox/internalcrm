import { PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/States';
import type { IconName } from '../icons';

/** Stub page for navigation items whose features arrive in a later phase. */
export function PlaceholderPage({
  title,
  description,
  icon = 'briefcase',
}: {
  title: string;
  description: string;
  icon?: IconName;
}) {
  return (
    <>
      <PageHeader title={title} />
      <div className="card">
        <EmptyState
          icon={icon}
          title={`${title} is coming soon`}
          message={description}
        />
      </div>
    </>
  );
}
