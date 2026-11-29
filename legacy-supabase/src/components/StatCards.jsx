import { ClipboardIcon, CheckCircleIcon, HourglassIcon } from "./Icons.jsx";

export function taskStats(tasks) {
  const completed = tasks.filter((t) => t.completed).length;
  return { total: tasks.length, completed, pending: tasks.length - completed };
}

export default function StatCards({ tasks }) {
  const s = taskStats(tasks);
  const cards = [
    { label: "Total Tasks", value: s.total, Icon: ClipboardIcon, cls: "stat-total" },
    { label: "Completed", value: s.completed, Icon: CheckCircleIcon, cls: "stat-done" },
    { label: "Pending", value: s.pending, Icon: HourglassIcon, cls: "stat-pending" },
  ];
  return (
    <section className="stats" aria-label="Task summary">
      {cards.map(({ label, value, Icon, cls }) => (
        <div key={label} className={`stat-card ${cls}`}>
          <Icon width={26} height={26} />
          <div>
            <div className="stat-value" data-testid={`stat-${cls}`}>{value}</div>
            <div className="stat-label">{label}</div>
          </div>
        </div>
      ))}
    </section>
  );
}
