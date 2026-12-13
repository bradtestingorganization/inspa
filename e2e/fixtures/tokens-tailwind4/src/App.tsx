// The shell (a nav with a dark-mode toggle) and two screens, /settings and /invoices, styled only with the
// @theme token utilities in app.css. Dark mode toggles `.dark` on <html>, so the theme overrides apply.
import { useState } from "react";
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes } from "react-router";

const INVOICES = [
  { id: "INV-1042", client: "Harbour Supply", amount: "$4,200.00", status: "Paid" },
  { id: "INV-1043", client: "Northwind Rowing", amount: "$1,180.50", status: "Overdue" },
  { id: "INV-1044", client: "Kelp & Co", amount: "$960.00", status: "Paid" },
];

function Shell() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    document.documentElement.classList.toggle("dark", !dark);
    setDark(!dark);
  };
  const link = ({ isActive }: { isActive: boolean }) =>
    `rounded-card px-3 py-1 ${isActive ? "bg-brand-500 text-neutral-0" : "text-neutral-900 hover:bg-neutral-100"}`;
  return (
    <div className="min-h-screen bg-neutral-0 font-display text-neutral-900">
      <nav className="flex items-center gap-2 border-b border-neutral-100 p-gutter">
        <strong className="mr-4 text-accent">Tidewater</strong>
        <NavLink to="/invoices" className={link}>
          Invoices
        </NavLink>
        <NavLink to="/settings" className={link}>
          Settings
        </NavLink>
        <button type="button" onClick={toggle} className="ml-auto rounded-card bg-neutral-100 px-3 py-1">
          {dark ? "Light mode" : "Dark mode"}
        </button>
      </nav>
      <main className="bg-surface p-gutter">
        <Outlet />
      </main>
    </div>
  );
}

function InvoicesPage() {
  return (
    <section>
      <h1 className="page-title mb-4 text-2xl font-semibold">Invoices</h1>
      <table className="w-full overflow-hidden rounded-card bg-neutral-100">
        <tbody>
          {INVOICES.map((inv) => (
            <tr key={inv.id} className="border-t border-neutral-0">
              <td className="p-3 text-neutral-500">{inv.id}</td>
              <td className="p-3">{inv.client}</td>
              <td className="p-3">{inv.amount}</td>
              <td className="p-3">
                <span className={`rounded-card px-2 py-0.5 text-neutral-0 ${inv.status === "Paid" ? "bg-success-500" : "bg-warning-500"}`}>
                  {inv.status}
                </span>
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
    <section className="max-w-md">
      <h1 className="page-title mb-4 text-2xl font-semibold">Settings</h1>
      <form className="flex flex-col gap-3 rounded-card bg-neutral-100 p-gutter" onSubmit={(e) => e.preventDefault()}>
        <label className="flex flex-col gap-1">
          <span className="text-neutral-500">Business name</span>
          <input className="rounded-card border border-neutral-500 bg-neutral-0 px-3 py-2" defaultValue="Tidewater Studio" />
        </label>
        <button type="submit" className="rounded-card bg-accent px-4 py-2 text-neutral-0">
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
