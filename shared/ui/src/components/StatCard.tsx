import { Icon, type IconName } from '../icons';

/** MarioX OS stat card: uppercase label, large number, icon bottom-right. */
export function StatCard({
  label,
  value,
  icon,
  tint = 'none',
}: {
  label: string;
  value: number | string;
  icon?: IconName;
  tint?: 'blue' | 'warm' | 'red' | 'none';
}) {
  return (
    <div className={`stat-card${tint !== 'none' ? ` tint-${tint}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-bottom">
        <div className="stat-value">{value}</div>
        {icon && (
          <div className="stat-icon">
            <Icon name={icon} size={22} />
          </div>
        )}
      </div>
    </div>
  );
}
