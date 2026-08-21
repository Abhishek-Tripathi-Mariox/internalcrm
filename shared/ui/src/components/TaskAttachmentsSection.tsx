import { useEffect, useRef, useState } from 'react';
import type { TaskAttachmentDto, TaskDto } from '../../../types/src/index';
import { api, ApiError } from '../api';
import { Icon } from '../icons';
import { FilePreview } from './FilePreview';
import { useToast } from './Toast';

const MAX_SIZE = 10 * 1024 * 1024;

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/**
 * Attachments on an existing task (screenshots, logs, docs — mainly bugs).
 * Each upload carries its own note. Keeps its own copy of the list so the
 * drawer updates instantly; `onUpdated` lets the parent sync its task list.
 */
export function TaskAttachmentsSection({
  task,
  onUpdated,
}: {
  task: TaskDto;
  onUpdated?: (task: TaskDto) => void;
}) {
  const { toast } = useToast();
  const [items, setItems] = useState<TaskAttachmentDto[]>(task.attachments ?? []);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<TaskAttachmentDto | null>(null);
  const [editNote, setEditNote] = useState<{ id: string; value: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setItems(task.attachments ?? []);
    setNote('');
  }, [task.id, task.attachments]);

  const add = async (file: File) => {
    if (file.size > MAX_SIZE) {
      toast('error', 'File is too large — the limit is 10 MB.');
      return;
    }
    setBusy(true);
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('Could not read the file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.post<{ item: TaskDto }>(`/tasks/${task.id}/attachments`, {
        name: file.name,
        url,
        note: note.trim() || undefined,
        size: file.size,
      });
      setItems(res.item.attachments);
      onUpdated?.(res.item);
      setNote('');
      toast('success', `"${file.name}" attached.`);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // Note-only entry — no file, just a comment (e.g. QA findings).
  const addNoteOnly = async () => {
    if (!note.trim()) {
      toast('error', 'Write the note first.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ item: TaskDto }>(`/tasks/${task.id}/attachments`, {
        note: note.trim(),
      });
      setItems(res.item.attachments);
      onUpdated?.(res.item);
      setNote('');
      toast('success', 'Note added.');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not add the note.');
    } finally {
      setBusy(false);
    }
  };

  const saveNote = async (att: TaskAttachmentDto) => {
    if (!editNote) return;
    setBusy(true);
    try {
      const res = await api.patch<{ item: TaskDto }>(
        `/tasks/${task.id}/attachments/${att.id}`,
        { note: editNote.value.trim() || null },
      );
      setItems(res.item.attachments);
      onUpdated?.(res.item);
      setEditNote(null);
      toast('success', 'Note updated.');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not update the note.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (att: TaskAttachmentDto) => {
    setBusy(true);
    try {
      const res = await api.delete<{ item: TaskDto }>(
        `/tasks/${task.id}/attachments/${att.id}`,
      );
      setItems(res.item.attachments);
      onUpdated?.(res.item);
      toast('success', 'Attachment removed.');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <label>Attachments{items.length > 0 ? ` (${items.length})` : ''}</label>
      {items.map((a) => (
        <div
          key={a.id}
          style={{
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '8px 10px',
            marginBottom: 6,
          }}
        >
          <div className="row spread" style={{ gap: 8 }}>
            {a.url ? (
              <button
                type="button"
                className="row"
                style={{
                  gap: 6,
                  minWidth: 0,
                  flexWrap: 'nowrap',
                  fontSize: 13,
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  color: 'var(--accent)',
                }}
                title="Preview"
                onClick={() => setPreview(a)}
              >
                <Icon name="file" size={14} />
                <span
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {a.name}
                </span>
              </button>
            ) : (
              <span
                className="row"
                style={{ gap: 6, minWidth: 0, flexWrap: 'nowrap', fontSize: 13, fontWeight: 600 }}
              >
                <Icon name="chat" size={14} /> Note
                {a.uploadedBy && (
                  <span className="muted" style={{ fontWeight: 400, fontSize: 11.5 }}>
                    — {a.uploadedBy.name}
                  </span>
                )}
              </span>
            )}
            <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
              {a.url && a.size > 0 && (
                <span className="muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                  {fmtBytes(a.size)}
                </span>
              )}
              {a.url && (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Preview"
                    aria-label={`Preview ${a.name}`}
                    onClick={() => setPreview(a)}
                  >
                    <Icon name="eye" size={14} />
                  </button>
                  <a
                    className="icon-btn"
                    href={a.url}
                    download={a.name}
                    title="Download"
                    aria-label={`Download ${a.name}`}
                  >
                    <Icon name="download" size={14} />
                  </a>
                </>
              )}
              <button
                type="button"
                className="icon-btn"
                title="Edit note"
                aria-label={`Edit note of ${a.name}`}
                disabled={busy}
                onClick={() => setEditNote({ id: a.id, value: a.note ?? '' })}
              >
                <Icon name="edit" size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Remove"
                aria-label={`Remove ${a.name}`}
                disabled={busy}
                onClick={() => remove(a)}
              >
                <Icon name="trash" size={14} />
              </button>
            </span>
          </div>
          {editNote?.id === a.id ? (
            <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'nowrap' }}>
              <input
                className="input"
                style={{ flex: 1 }}
                autoFocus
                placeholder="Note…"
                value={editNote.value}
                onChange={(e) => setEditNote({ id: a.id, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    saveNote(a);
                  }
                  if (e.key === 'Escape') setEditNote(null);
                }}
              />
              <button
                type="button"
                className="icon-btn"
                title="Save note"
                disabled={busy}
                onClick={() => saveNote(a)}
              >
                <Icon name="check" size={15} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Cancel"
                onClick={() => setEditNote(null)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          ) : (
            a.note && (
              <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                {a.note}
              </div>
            )
          )}
        </div>
      ))}
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <input
          className="input"
          style={{ flex: 1 }}
          placeholder="Write a note… (attach a file with it, or add note only)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          title="Attach a file (the note goes with it)"
        >
          <Icon name="file" size={15} /> {busy ? 'Uploading…' : 'Attach file'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || !note.trim()}
          onClick={addNoteOnly}
          title="Add the note without any file"
        >
          <Icon name="chat" size={15} /> Add note
        </button>
        <input
          ref={fileRef}
          type="file"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) add(f);
          }}
        />
      </div>
      <span className="hint">
        Files any type, max 10 MB each — or a note alone (e.g. QA findings). Notes are editable
        later via the pencil icon.
      </span>
      {preview?.url && (
        <FilePreview
          file={{ name: preview.name, url: preview.url, size: preview.size, note: preview.note }}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
