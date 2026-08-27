import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';

/**
 * Copies one value — an email, a phone number — to the clipboard.
 *
 * The tick replaces the icon for a moment rather than raising a toast: this
 * sits next to a value in a list, is pressed repeatedly, and a stack of
 * "Copied" toasts for something the user can see happened is noise.
 *
 * `navigator.clipboard` needs a secure context, which a plain-HTTP LAN
 * deployment is not — hence the textarea fallback, so the button works on the
 * office network rather than silently doing nothing.
 */
export function CopyButton({
  value,
  label,
  className = 'icon-btn',
}: {
  value: string;
  /** What is being copied, for the screen-reader label: "email", "phone". */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      // Nothing to say: the value is on screen and can still be selected.
    }
  };

  return (
    <button
      type="button"
      className={className}
      onClick={(e) => {
        // These live inside cards that open a drawer when clicked.
        e.stopPropagation();
        void copy();
      }}
      title={copied ? 'Copied' : `Copy ${label}`}
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />
    </button>
  );
}
