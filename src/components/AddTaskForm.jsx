import { useEffect, useRef, useState } from "react";
import { createTask, newRequestId, checkTitle, TITLE_MAX } from "../lib/api";
import { functionErrorMessage } from "../lib/errors";
import { useToast } from "./Toast.jsx";
import { PlusIcon } from "./Icons.jsx";

export default function AddTaskForm({ focusSignal }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestIdRef = useRef(null); // reused on retry => no duplicate tasks
  const inputRef = useRef(null);
  const toast = useToast();

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const problem = checkTitle(title);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    requestIdRef.current ??= newRequestId();
    try {
      await createTask(title, requestIdRef.current);
      requestIdRef.current = null;
      setTitle("");
      toast("Task added.");
    } catch (err) {
      setError(functionErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remaining = TITLE_MAX - [...title.trim()].length;
  return (
    <form className="add-form" onSubmit={submit} noValidate>
      <label htmlFor="new-task" className="sr-only">New task title</label>
      <input
        id="new-task"
        ref={inputRef}
        className="input"
        value={title}
        maxLength={TITLE_MAX * 2}
        placeholder="What do you need to do?"
        onChange={(e) => {
          setTitle(e.target.value);
          requestIdRef.current = null; // new text = new request
          if (error) setError("");
        }}
        aria-invalid={!!error}
        aria-describedby="new-task-help"
        disabled={busy}
      />
      <button className="btn btn-primary" type="submit" disabled={busy}>
        <PlusIcon width={18} height={18} /> {busy ? "Adding..." : "Add Task"}
      </button>
      <div id="new-task-help" className={error ? "field-error" : "field-hint"} role={error ? "alert" : undefined}>
        {error || (remaining < 20 ? `${remaining} characters left` : " ")}
      </div>
    </form>
  );
}
