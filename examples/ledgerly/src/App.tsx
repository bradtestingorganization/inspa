import { useEffect, useState } from "react";
import { InvoicesRoute } from "./billing/InvoicesLoader.js";
import { parsePageState } from "./billing/InvoicesPage.js";
import { CustomersPage } from "./customers/CustomersPage.js";
import { DashboardPage } from "./dashboard/DashboardPage.js";
import { navItems, Sidebar } from "./layout/Sidebar.js";
import { SettingsPage } from "./settings/SettingsPage.js";
import "./App.css";

/** Unknown paths (including "/") land on the Invoices page. */
function normalize(path: string): string {
  return navItems.some((i) => i.href === path) ? path : "/invoices";
}

export function App() {
  const [path, setPath] = useState(() => normalize(window.location.pathname));
  // Only so a popstate that changes just the query (e.g. `?state=empty`) re-renders.
  const [, setSearch] = useState(() => window.location.search);

  useEffect(() => {
    // Keep the query string (e.g. `?state=empty`) when normalizing the path.
    if (window.location.pathname !== path) window.history.replaceState(null, "", path + window.location.search);
    const onPop = () => {
      setPath(normalize(window.location.pathname));
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Only on mount: later navigations push their own history entries.
  }, []);

  const navigate = (href: string) => {
    if (href !== path) window.history.pushState(null, "", href);
    setPath(href);
  };

  // Demo states for design work: `?state=empty|error`, re-read on every navigation (the demo has
  // no data layer; Inspa's Data row switches them, #291).
  const pageState = parsePageState(window.location.search);
  return (
    <div className="app">
      <Sidebar currentPath={path} onNavigate={navigate} />
      <main className="app__main">
        {/* One page file per nav route (SR-7, #1137), behind this hand-rolled router on purpose: the runtime
            fallback for apps without a router library stays covered. */}
        {path === "/dashboard" ? (
          <DashboardPage />
        ) : path === "/customers" ? (
          <CustomersPage />
        ) : path === "/settings" ? (
          <SettingsPage />
        ) : (
          <InvoicesRoute state={pageState} />
        )}
      </main>
    </div>
  );
}
