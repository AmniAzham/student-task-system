export default function Spinner({ label = "Loading...", fullScreen = false, small = false }) {
  const el = (
    <div className={small ? "spinner-inline" : "spinner-wrap"} role="status" aria-live="polite">
      <span className={small ? "spinner spinner-sm" : "spinner"} />
      {!small && <span className="spinner-label">{label}</span>}
      {small && <span className="sr-only">{label}</span>}
    </div>
  );
  return fullScreen ? <div className="fullscreen-center">{el}</div> : el;
}
