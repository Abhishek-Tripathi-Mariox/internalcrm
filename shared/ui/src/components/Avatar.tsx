import { initials } from '../../../utils/src/index';

/** Photo avatar when a picture exists, initials square otherwise. */
export function Avatar({
  name,
  src,
  size = 32,
}: {
  name: string;
  src?: string | null;
  size?: number;
}) {
  if (src) {
    return (
      <img
        className="avatar-img"
        src={src}
        alt={name}
        title={name}
        style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}
      />
    );
  }
  return (
    <div
      className="avatar"
      title={name}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.34)),
        borderRadius: Math.round(size * 0.28),
      }}
    >
      {initials(name)}
    </div>
  );
}
