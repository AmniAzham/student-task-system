import { useState } from "react";
import TaskItem from "./TaskItem.jsx";
import ConfirmDialog from "./ConfirmDialog.jsx";
import Spinner from "./Spinner.jsx";
import { deleteTask } from "../lib/api";
import { functionErrorMessage } from "../lib/errors";
import { useToast } from "./Toast.jsx";

export default function TaskList({ tasks, loading, error, emptyText = "No tasks yet. Add your first task above." }) {
  const [pendingDelete, setPendingDelete] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const confirmDelete = async () => {
    setBusy(true);
    try {
      await deleteTask(pendingDelete.id);
      toast("Task deleted.");
      setPendingDelete(null);
    } catch (err) {
      toast(functionErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Spinner label="Loading tasks..." />;
  if (error) return <div className="alert alert-error" role="alert">{error}</div>;
  if (!tasks.length) return <p className="empty">{emptyText}</p>;

  return (
    <>
      <ul className="task-list" aria-label="Tasks">
        {tasks.map((t) => (
          <TaskItem key={t.id} task={t} onRequestDelete={setPendingDelete} />
        ))}
      </ul>
      <ConfirmDialog
        open={!!pendingDelete}
        title="Delete task?"
        message={pendingDelete ? `"${pendingDelete.title}" will be permanently deleted.` : ""}
        busy={busy}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}
