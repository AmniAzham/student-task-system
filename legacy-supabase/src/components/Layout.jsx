import { NavLink, useNavigate } from "react-router-dom";
import { supabase } from "../supabase";
import { HomeIcon, ListIcon, UserIcon, LogoutIcon, PlusIcon, LogoIcon } from "./Icons.jsx";

/** Name chosen at registration (stored in Supabase user_metadata), else the email prefix. */
export function displayName(user) {
  const meta = user.user_metadata || {};
  const name = typeof meta.full_name === "string" ? meta.full_name : meta.display_name;
  return (typeof name === "string" && name.trim()) || user.email?.split("@")[0] || "Student";
}

export const logout = () => supabase.auth.signOut();

const NAV = [
  { to: "/", label: "Dashboard", Icon: HomeIcon, end: true },
  { to: "/tasks", label: "Tasks", Icon: ListIcon },
  { to: "/profile", label: "Profile", Icon: UserIcon },
];

export default function Layout({ user, children }) {
  const navigate = useNavigate();
  const name = displayName(user);

  return (
    <div className="app-shell">
      <a href="#main" className="skip-link">Skip to content</a>

      {/* Sidebar: desktop & tablet */}
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand"><LogoIcon width={30} height={30} /> <span>Task Web App</span></div>
        <nav>
          {NAV.map(({ to, label, Icon, end }) => (
            <NavLink key={to} to={to} end={end} className="nav-link">
              <Icon /> <span>{label}</span>
            </NavLink>
          ))}
          <button className="nav-link nav-button" onClick={logout}>
            <LogoutIcon /> <span>Logout</span>
          </button>
        </nav>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="brand brand-mobile"><LogoIcon width={26} height={26} /> <span>Task Web App</span></div>
          <div className="user-chip" title={user.email}>
            <span className="avatar" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
            <span className="user-chip-name">{name}</span>
          </div>
          <button className="icon-btn logout-mobile" onClick={logout} aria-label="Logout">
            <LogoutIcon />
          </button>
        </header>
        <main id="main" className="content">{children}</main>
      </div>

      {/* Bottom navigation: mobile */}
      <nav className="bottom-nav" aria-label="Mobile navigation">
        <NavLink to="/" end className="bottom-link"><HomeIcon /><span>Home</span></NavLink>
        <button className="bottom-link bottom-add" onClick={() => navigate("/", { state: { focusAdd: Date.now() } })}>
          <PlusIcon /><span>Add</span>
        </button>
        <NavLink to="/tasks" className="bottom-link"><ListIcon /><span>Tasks</span></NavLink>
        <NavLink to="/profile" className="bottom-link"><UserIcon /><span>Profile</span></NavLink>
      </nav>
    </div>
  );
}
