import { Link, Outlet } from "react-router";
import { Icon } from "../ui/Icon";

export function MarketingLayout() {
  return (
    <div className="marketing min-h-screen bg-white text-slate-900">
      <header className="marketing-header flex items-center justify-between border-b border-slate-200 px-8 py-4">
        <span className="brand flex items-center gap-2 font-semibold">
          <Icon name="spark" label="Studio" />
          Studio
        </span>
        <nav className="marketing-nav flex gap-4" aria-label="Main">
          <Link className="nav-link" to="/login">
            Sign in
          </Link>
          <Link className="nav-link" to="/app">
            Open the app
          </Link>
        </nav>
      </header>
      <main className="marketing-main mx-auto max-w-3xl px-8 py-12">
        <Outlet />
      </main>
      <footer className="marketing-footer border-t border-slate-200 px-8 py-4 text-sm text-slate-500">
        <a href="#root">Back to top</a>
      </footer>
    </div>
  );
}
