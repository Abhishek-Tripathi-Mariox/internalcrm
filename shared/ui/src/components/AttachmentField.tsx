import { useRef, useState } from 'react';
import { Icon } from '../icons';

const MAX_MB = 10;

/**
 * Generic attachment picker: any file type up to 10MB, stored as a data URL.
 * Shows the current file with a download link and a remove button.
 */
export function AttachmentField({
  label = 'Attachment',
  name,
  url,
  onChange,
  hint = 'Any file type — max 10 MB',
}: {
  label?: string;
  name: string;
  url: string;
  onChange: (name: string, url: string) => void;
  hint?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const onPick = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`File must be smaller than ${MAX_MB} MB.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      onChange(file.name, String(reader.result ?? ''));
      setError(null);
    };
    reader.onerror = () => setError('Could not read the file.');
    reader.readAsDataURL(file);
  };

  return (
    <div className="field">
      <label>{label}</label>
      {name ? (
        <div
          className="row spread"
          style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '9px 12px' }}
        >
          <span className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'nowrap' }}>
            <Icon name="inbox" size={16} />
            {url ? (
              <a
                href={url}
                download={name}
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {name}
              </a>
            ) : (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {name}
              </span>
            )}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Remove attachment"
            onClick={() => onChange('', '')}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      ) : (
        <button type="button" className="add-dashed" onClick={() => input.current?.click()}>
          <Icon name="plus" size={16} /> Attach File
        </button>
      )}
      <span className="hint">{hint}</span>
      {error && (
        <div className="limit-msg" role="alert">
          <Icon name="warning" size={14} /> {error}
        </div>
      )}
      <input
        ref={input}
        type="file"
        style={{ display: 'none' }}
        onChange={(e) => {
          onPick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
