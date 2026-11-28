import { NavLink, Outlet } from "react-router";
import { Icon } from "../ui/Icon";

export function AppShell() {
  return (
    <div className="shell flex min-h-screen bg-slate-50 text-slate-900">
      <aside className="shell-sidebar w-56 border-r border-slate-200 bg-white p-4">
        <p className="shell-brand mb-4 font-semibold">Studio</p>
        <nav className="shell-nav flex flex-col gap-2" aria-label="App">
          <NavLink className="shell-link flex items-center gap-2" to="/app" end>
            <Icon name="folder" label="Projects" />
            <span className="shell-link-text">Projects</span>
          </NavLink>
          <NavLink className="shell-link flex items-center gap-2" to="/app/settings">
            <Icon name="gear" label="Settings" />
            <span className="shell-link-text">Settings</span>
          </NavLink>
        </nav>
      </aside>
      <main className="shell-main flex-1 p-8">
        <Outlet />
      </main>
    </div>
  );
}
