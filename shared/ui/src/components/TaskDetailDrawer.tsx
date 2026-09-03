import { useRef, useState } from "react";
import type { TaskAttachmentDto, TaskDto } from "../../../types/src/index";
import {
  formatDate,
  formatDateTime,
  milestoneLabel,
  taskStatusLabel,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { useToast } from "./Toast";
import { useTaskOptions } from "../taskOptions";
import { Drawer } from "./Drawer";
import { FilePreview } from "./FilePreview";
import { PriorityChip, Tag, TaskStatusChip } from "./chips";
import { Icon } from "../icons";
import { TaskHistory } from "./TaskHistory";

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function isOverdue(t: TaskDto): boolean {
  return (
    !!t.dueDate &&
    t.status !== "DONE" &&
    new Date(t.dueDate).getTime() < Date.now()
  );
}

/**
 * Read-only task details for the employee portal: everything the assignee
 * needs to actually do the work — description, project/milestone, hours,
 * attachments — plus the one thing they may change, the status.
 * Editing the task itself stays with managers, so no other field is writable.
 */
export function TaskDetailDrawer({
  task,
  onClose,
  onStatusChange,
  onUpdated,
  onEdit,
  busy = false,
}: {
  task: TaskDto | null;
  onClose: () => void;
  /** Omit to render a purely read-only drawer (e.g. a lead viewing a report). */
  onStatusChange?: (task: TaskDto, status: string) => void;
  /** Called after an attachment or note is added, edited or removed. */
  onUpdated?: (task: TaskDto) => void;
  /** Provide to show an Edit button — a team lead editing their team's work. */
  onEdit?: (task: TaskDto) => void;
  busy?: boolean;
}) {
  const [preview, setPreview] = useState<TaskAttachmentDto | null>(null);
  const { options } = useTaskOptions();
  const { user } = useAuth();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  const [attBusy, setAttBusy] = useState(false);
  const [editNote, setEditNote] = useState<{
    id: string;
    value: string;
  } | null>(null);

  // The assignee may add evidence and notes to their own task — the same rule
  // the server enforces on /my/tasks/:id/attachments. A lead looking at a team
  // member's task gets the read-only view.
  const isMine = !!task && !!user && task.assignee?.id === user.id;
  const canContribute = isMine && !!onUpdated;

  const post = async (body: Record<string, unknown>, done: string) => {
    if (!task) return;
    setAttBusy(true);
    try {
      const res = await api.post<{ item: TaskDto }>(
        `/my/tasks/${task.id}/attachments`,
        body,
      );
      onUpdated?.(res.item);
      setNote("");
      toast("success", done);
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not save that.",
      );
    } finally {
      setAttBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const attachFile = async (file: File) => {
    if (file.size > 10 * 1024 * 1024) {
      toast("error", "File is too large — the limit is 10 MB.");
      return;
    }
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    }).catch(() => null);
    if (!url) {
      toast("error", "Could not read the file.");
      return;
    }
    await post(
      { name: file.name, url, note: note.trim() || undefined, size: file.size },
      `"${file.name}" attached.`,
    );
  };

  const saveEditedNote = async () => {
    if (!task || !editNote) return;
    setAttBusy(true);
    try {
      const res = await api.patch<{ item: TaskDto }>(
        `/my/tasks/${task.id}/attachments/${editNote.id}`,
        { note: editNote.value.trim() || null },
      );
      onUpdated?.(res.item);
      setEditNote(null);
      toast("success", "Note updated.");
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not update the note.",
      );
    } finally {
      setAttBusy(false);
    }
  };

  const removeAttachment = async (id: string) => {
    if (!task) return;
    setAttBusy(true);
    try {
      const res = await api.delete<{ item: TaskDto }>(
        `/my/tasks/${task.id}/attachments/${id}`,
      );
      onUpdated?.(res.item);
      toast("success", "Removed.");
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not remove that.",
      );
    } finally {
      setAttBusy(false);
    }
  };

  if (!task) return null;
  const overdue = isOverdue(task);

  return (
    <>
      <Drawer
        open={!!task}
        title={task.title}
        onClose={onClose}
        footer={
          onStatusChange ? (
            <>
              <div
                style={{
                  marginRight: "auto",
                  alignSelf: "center",
                  minWidth: 170,
                }}
              >
                <div
                  className="muted"
                  style={{ fontSize: 12, marginBottom: 2 }}
                >
                  Update status
                </div>
                <select
                  className="select"
                  value={task.status}
                  disabled={busy}
                  onChange={(e) => onStatusChange(task, e.target.value)}
                  aria-label={`Update status of ${task.title}`}
                >
                  {options.statuses.map((s) => (
                    <option key={s} value={s}>
                      {taskStatusLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
              {onEdit && (
                <button type="button" className="btn" onClick={() => onEdit(task)}>
                  <Icon name="edit" size={15} /> Edit
                </button>
              )}
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            </>
          ) : (
            <>
              {onEdit && (
                <button
                  type="button"
                  className="btn"
                  style={{ marginRight: "auto" }}
                  onClick={() => onEdit(task)}
                >
                  <Icon name="edit" size={15} /> Edit
                </button>
              )}
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            </>
          )
        }
      >
        <div className="row" style={{ gap: 10, marginBottom: 16 }}>
          <TaskStatusChip status={task.status} />
          <PriorityChip priority={task.priority} />
          {overdue && <span className="status-chip status-bad">Overdue</span>}
        </div>

        {task.description ? (
          <div className="field">
            <label>Description</label>
            <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>
              {task.description}
            </div>
          </div>
        ) : (
          <p className="muted" style={{ fontSize: 13.5, marginTop: 0 }}>
            No description was added for this task.
          </p>
        )}

        <div className="divider" />

        <dl className="kv">
          <dt>Project</dt>
          <dd>
            {task.projectName ? (
              <Tag>{task.projectName}</Tag>
            ) : (
              <span className="muted">—</span>
            )}
          </dd>
          <dt>Milestone</dt>
          <dd>
            {task.milestoneName ? (
              milestoneLabel(task.milestoneName, task.milestoneHours)
            ) : (
              <span className="muted">—</span>
            )}
          </dd>
          <dt>Department</dt>
          <dd>{task.departmentName}</dd>
          <dt>Assignee</dt>
          <dd>
            {task.assignee?.name ?? <span className="muted">Unassigned</span>}
          </dd>
          {/* Who asked for the work. It never changes hands, unlike the
              assignee, which is why both are worth showing. */}
          <dt>Created by</dt>
          <dd>{task.createdBy?.name ?? <span className="muted">—</span>}</dd>
          <dt>Allocated hours</dt>
          <dd>
            {task.allocatedHours > 0 ? (
              `${task.allocatedHours}h`
            ) : (
              <span className="muted">—</span>
            )}
          </dd>
          <dt>Due date</dt>
          <dd>
            {task.dueDate ? (
              <span className={`deadline-cell${overdue ? " overdue" : ""}`}>
                <Icon name={overdue ? "warning" : "calendar"} size={13} />
                {formatDate(task.dueDate)}
              </span>
            ) : (
              <span className="muted">—</span>
            )}
          </dd>
        </dl>

        <div className="divider" />
        <div className="field">
          <label>
            Attachments &amp; notes
            {task.attachments.length > 0 ? ` (${task.attachments.length})` : ""}
          </label>
          {task.attachments.length === 0 && (
            <p className="muted" style={{ fontSize: 13, margin: "0 0 8px" }}>
              {canContribute
                ? "Nothing here yet — attach a screenshot or leave a note below."
                : "No attachments or notes on this task yet."}
            </p>
          )}
          {task.attachments.map((a) => (
            <div
              key={a.id}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "8px 10px",
                marginBottom: 6,
              }}
            >
              <div className="row spread" style={{ gap: 8 }}>
                <span
                  className="row"
                  style={{
                    gap: 6,
                    minWidth: 0,
                    flexWrap: "nowrap",
                    fontSize: 13,
                  }}
                >
                  <Icon name={a.url ? "file" : "chat"} size={14} />
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontWeight: a.url ? 400 : 600,
                    }}
                  >
                    {a.url ? a.name : "Note"}
                  </span>
                </span>
                <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                  {a.url && a.size > 0 && (
                    <span
                      className="muted"
                      style={{ fontSize: 11.5, whiteSpace: "nowrap" }}
                    >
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
                  {canContribute && a.uploadedBy?.id === user?.id && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Edit note"
                        aria-label={`Edit note of ${a.name}`}
                        disabled={attBusy}
                        onClick={() =>
                          setEditNote({ id: a.id, value: a.note ?? "" })
                        }
                      >
                        <Icon name="edit" size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Remove"
                        aria-label={`Remove ${a.name}`}
                        disabled={attBusy}
                        onClick={() => removeAttachment(a.id)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  )}
                </span>
              </div>
              {editNote?.id === a.id ? (
                <div
                  className="row"
                  style={{ gap: 6, marginTop: 6, flexWrap: "nowrap" }}
                >
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    autoFocus
                    value={editNote.value}
                    onChange={(e) =>
                      setEditNote({ id: a.id, value: e.target.value })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        saveEditedNote();
                      }
                      if (e.key === "Escape") setEditNote(null);
                    }}
                    aria-label="Edit note"
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    title="Save"
                    disabled={attBusy}
                    onClick={saveEditedNote}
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
              {a.uploadedBy && (
                <div className="cell-sub" style={{ marginTop: 2 }}>
                  {a.uploadedBy.name} · {formatDateTime(a.createdAt)}
                </div>
              )}
            </div>
          ))}

          {canContribute ? (
            <>
              <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="Write a note… (attach a file with it, or note only)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={attBusy}
                  onClick={() => fileRef.current?.click()}
                  title="Attach a file (the note goes with it)"
                >
                  <Icon name="file" size={15} />{" "}
                  {attBusy ? "Saving…" : "Attach"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={attBusy || !note.trim()}
                  onClick={() => post({ note: note.trim() }, "Note added.")}
                >
                  <Icon name="chat" size={15} /> Add note
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) attachFile(f);
                }}
              />
              <span className="hint">
                Any file type, max 10 MB. You can reword or remove what you
                added; entries from your manager or QA stay as they are.
              </span>
            </>
          ) : (
            task.attachments.length > 0 && (
              <span className="hint">
                Added by the assignee, a manager or QA — read-only here.
              </span>
            )
          )}
        </div>
        {/* Last, after the details and the files: history is what you
            scroll to, not what you land on. */}
        <div className="divider" />
        <div className="field">
          <label>Activity</label>
          <TaskHistory taskId={task.id} />
        </div>
      </Drawer>

      {preview?.url && (
        <FilePreview
          file={{
            name: preview.name,
            url: preview.url,
            size: preview.size,
            note: preview.note,
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
