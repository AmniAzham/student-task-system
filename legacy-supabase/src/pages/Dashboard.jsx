import { useLocation } from "react-router-dom";
import AddTaskForm from "../components/AddTaskForm.jsx";
import StatCards from "../components/StatCards.jsx";
import TaskList from "../components/TaskList.jsx";
import { displayName } from "../components/Layout.jsx";

export default function Dashboard({ user, taskState }) {
  const location = useLocation();
  const { tasks, loading, error } = taskState;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Hi, {displayName(user)} <span aria-hidden="true">👋</span></h1>
          <p className="muted">Manage, track and complete your tasks</p>
        </div>
      </div>
      <StatCards tasks={tasks} />
      <section className="panel" aria-labelledby="mytasks">
        <h2 id="mytasks">My Tasks</h2>
        <AddTaskForm focusSignal={location.state?.focusAdd} />
        <TaskList tasks={tasks.slice(0, 8)} loading={loading} error={error} />
        {tasks.length > 8 && <p className="muted small">Showing the 8 most recent tasks. See all on the Tasks page.</p>}
      </section>
    </>
  );
}
