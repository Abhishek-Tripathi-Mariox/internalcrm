import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import { LoadingBlock } from './States';

export interface PreviewFile {
  name: string;
  /** base64 data URL. */
  url: string;
  size?: number;
  note?: string | null;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function mimeOf(url: string): string {
  const m = /^data:([^;,]+)/.exec(url);
  return m ? m[1].toLowerCase() : '';
}

/**
 * In-app preview modal for stored files (documents, bug screenshots, logs):
 * images, PDFs, text/JSON, video and audio render inline; anything else
 * falls back to a download prompt. Shows the file's note when present.
 */
export function FilePreview({ file, onClose }: { file: PreviewFile; onClose: () => void }) {
  const mime = mimeOf(file.url);
  const kind = mime.startsWith('image/')
    ? 'image'
    : mime === 'application/pdf'
      ? 'pdf'
      : mime.startsWith('text/') || mime === 'application/json'
        ? 'text'
        : mime.startsWith('video/')
          ? 'video'
          : mime.startsWith('audio/')
            ? 'audio'
            : 'none';

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let revoke: string | null = null;
    setBlobUrl(null);
    setText(null);
    // PDFs and media play more reliably from a blob URL than a data URL.
    if (kind === 'pdf' || kind === 'video' || kind === 'audio') {
      fetch(file.url)
        .then((r) => r.blob())
        .then((b) => {
          revoke = URL.createObjectURL(b);
          setBlobUrl(revoke);
        })
        .catch(() => setBlobUrl(null));
    } else if (kind === 'text') {
      try {
        const base64 = file.url.slice(file.url.indexOf(',') + 1);
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        setText(new TextDecoder().decode(bytes).slice(0, 200_000));
      } catch {
        setText(null);
      }
    }
    return () => {
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [file, kind]);

  const loading = (kind === 'pdf' || kind === 'video' || kind === 'audio') && !blobUrl;

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview of ${file.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="preview-head">
          <Icon name="file" size={16} />
          <span className="preview-name">{file.name}</span>
          {file.size != null && file.size > 0 && (
            <span className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
              {fmtBytes(file.size)}
            </span>
          )}
          <a
            className="icon-btn"
            href={file.url}
            download={file.name}
            title="Download"
            aria-label={`Download ${file.name}`}
          >
            <Icon name="download" size={16} />
          </a>
          <button
            type="button"
            className="icon-btn"
            title="Close"
            aria-label="Close preview"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        {file.note && (
          <div
            className="muted"
            style={{ padding: '8px 16px', borderBottom: '1px solid var(--line)', fontSize: 13 }}
          >
            {file.note}
          </div>
        )}
        <div className="preview-body">
          {kind === 'image' && <img src={file.url} alt={file.name} />}
          {kind === 'pdf' && blobUrl && <iframe src={blobUrl} title={file.name} />}
          {kind === 'video' && blobUrl && <video controls src={blobUrl} />}
          {kind === 'audio' && blobUrl && <audio controls src={blobUrl} style={{ width: '80%' }} />}
          {kind === 'text' &&
            (text !== null ? (
              <pre>{text}</pre>
            ) : (
              <div className="preview-fallback">Could not read this file as text.</div>
            ))}
          {loading && <LoadingBlock />}
          {kind === 'none' && (
            <div className="preview-fallback">
              <Icon name="file" size={34} />
              <div style={{ fontWeight: 600, color: 'var(--ink)' }}>
                No preview for this file type
              </div>
              <div style={{ fontSize: 13 }}>Download it to open in the right app.</div>
              <a className="btn btn-primary" href={file.url} download={file.name}>
                <Icon name="download" size={16} /> Download
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
