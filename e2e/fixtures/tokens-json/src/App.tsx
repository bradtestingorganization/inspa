// The shell (a nav with a dark-mode toggle) and two screens, /settings and /invoices, styled only with the
// tokens in tokens.json (built to tokens.css by build-tokens.mjs, used through styles.css). Dark mode sets data-theme="dark" on <html>.
import { useState } from "react";
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes } from "react-router";

const INVOICES = [
  { id: "INV-1042", client: "Harbour Supply", amount: "$4,200.00", status: "Paid" },
  { id: "INV-1043", client: "Northwind Rowing", amount: "$1,180.50", status: "Overdue" },
  { id: "INV-1044", client: "Kelp & Co", amount: "$960.00", status: "Paid" },
];

function Shell() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const toggle = () => {
    if (dark) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = "dark";
    setDark(!dark);
  };
  const link = ({ isActive }: { isActive: boolean }) => (isActive ? "nav-link active" : "nav-link");
  return (
    <div className="shell">
      <nav className="nav">
        <strong className="brand">Tidewater</strong>
        <NavLink to="/invoices" className={link}>
          Invoices
        </NavLink>
        <NavLink to="/settings" className={link}>
          Settings
        </NavLink>
        <button type="button" onClick={toggle} className="mode-toggle">
          {dark ? "Light mode" : "Dark mode"}
        </button>
      </nav>
      <main>
        <Outlet />
      </main>
    </div>
  );
}

function InvoicesPage() {
  return (
    <section>
      <h1 className="page-title">Invoices</h1>
      <table className="table">
        <tbody>
          {INVOICES.map((inv) => (
            <tr key={inv.id}>
              <td className="muted">{inv.id}</td>
              <td>{inv.client}</td>
              <td>{inv.amount}</td>
              <td>
                <span className={`pill ${inv.status === "Paid" ? "paid" : "overdue"}`}>{inv.status}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SettingsPage() {
  return (
    <section>
      <h1 className="page-title">Settings</h1>
      <form className="form" onSubmit={(e) => e.preventDefault()}>
        <label className="field">
          <span className="muted">Business name</span>
          <input defaultValue="Tidewater Studio" />
        </label>
        <button type="submit" className="button">
          Save changes
        </button>
      </form>
    </section>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Navigate to="/invoices" replace />} />
          <Route path="invoices" element={<InvoicesPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
