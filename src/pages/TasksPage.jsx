import { useMemo, useState } from "react";
import AddTaskForm from "../components/AddTaskForm.jsx";
import TaskList from "../components/TaskList.jsx";
import { taskStats } from "../components/StatCards.jsx";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "completed", label: "Completed" },
];

export default function TasksPage({ taskState }) {
  const [filter, setFilter] = useState("all");
  const { tasks, loading, error } = taskState;
  const s = taskStats(tasks);
  const counts = { all: s.total, pending: s.pending, completed: s.completed };

  const visible = useMemo(() => {
    if (filter === "pending") return tasks.filter((t) => !t.completed);
    if (filter === "completed") return tasks.filter((t) => t.completed);
    return tasks;
  }, [tasks, filter]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Tasks</h1>
          <p className="muted">All of your tasks in one place</p>
        </div>
      </div>
      <section className="panel">
        <AddTaskForm />
        <div className="filters" role="group" aria-label="Filter tasks">
          {FILTERS.map((f) => (
            <button key={f.key} className={`chip ${filter === f.key ? "active" : ""}`}
              aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label} <span className="chip-count">{counts[f.key]}</span>
            </button>
          ))}
        </div>
        <TaskList tasks={visible} loading={loading} error={error}
          emptyText={filter === "all" ? "No tasks yet. Add your first task above." : `No ${filter} tasks.`} />
      </section>
    </>
  );
}
