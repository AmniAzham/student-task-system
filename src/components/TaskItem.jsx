import { useEffect, useRef, useState } from "react";
import { toggleTask, editTask, checkTitle, TITLE_MAX } from "../lib/api";
import { functionErrorMessage } from "../lib/errors";
import { useToast } from "./Toast.jsx";
import { EditIcon, TrashIcon, CheckIcon, CloseIcon } from "./Icons.jsx";

function formatDate(value) {
  if (!value) return "";
  const d = typeof value.toDate === "function" ? value.toDate() : new Date(value); // Firestore Timestamp
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export default function TaskItem({ task, onRequestDelete }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);
  const toast = useToast();

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const onToggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await toggleTask(task.id);
      toast(res.completed ? "Marked as complete." : "Marked as incomplete.");
    } catch (err) {
      toast(functionErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    const problem = checkTitle(draft);
    if (problem) return setError(problem);
    if (draft.trim() === task.title) return setEditing(false);
    setBusy(true);
    try {
      await editTask(task.id, draft);
      setEditing(false);
      toast("Task updated.");
    } catch (err) {
      setError(functionErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    setDraft(task.title);
    setError("");
    setEditing(false);
  };

  if (editing) {
    return (
      <li className="task-item editing">
        <form className="edit-form" onSubmit={save} noValidate>
          <label htmlFor={`edit-${task.id}`} className="sr-only">Edit task title</label>
          <input
            id={`edit-${task.id}`}
            ref={inputRef}
            className="input"
            value={draft}
            maxLength={TITLE_MAX * 2}
            onChange={(e) => { setDraft(e.target.value); setError(""); }}
            onKeyDown={(e) => e.key === "Escape" && cancel()}
            aria-invalid={!!error}
            disabled={busy}
          />
          <button className="icon-btn icon-btn-ok" type="submit" aria-label="Save changes" disabled={busy}>
            <CheckIcon />
          </button>
          <button className="icon-btn" type="button" onClick={cancel} aria-label="Cancel editing" disabled={busy}>
            <CloseIcon />
          </button>
        </form>
        {error && <div className="field-error" role="alert">{error}</div>}
      </li>
    );
  }

  return (
    <li className={`task-item ${task.completed ? "done" : ""}`} data-testid="task-item">
      <label className="task-check">
        <input
          type="checkbox"
          checked={!!task.completed}
          onChange={onToggle}
          disabled={busy}
          aria-label={`Mark "${task.title}" as ${task.completed ? "incomplete" : "complete"}`}
        />
        <span className="checkmark" aria-hidden="true"><CheckIcon width={14} height={14} /></span>
      </label>
      <div className="task-body">
        {/* React escapes this text, so HTML/script in a title is shown as plain text. */}
        <span className="task-title">{task.title}</span>
        <span className="task-meta">{task.completed ? "Completed" : "Pending"} · {formatDate(task.createdAt)}</span>
      </div>
      <div className="task-actions">
        <button className="icon-btn icon-btn-edit" onClick={() => setEditing(true)} disabled={busy}
          aria-label={`Edit "${task.title}"`}>
          <EditIcon width={18} height={18} />
        </button>
        <button className="icon-btn icon-btn-delete" onClick={() => onRequestDelete(task)} disabled={busy}
          aria-label={`Delete "${task.title}"`}>
          <TrashIcon width={18} height={18} />
        </button>
      </div>
    </li>
  );
}
