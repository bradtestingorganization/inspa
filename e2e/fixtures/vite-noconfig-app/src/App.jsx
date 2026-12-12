// The shell and its two screens, picked by the path (no router: the smallest app a direct edit can change).
import React from "react"; // Vite with no config has no React plugin: keep the classic JSX transform working too.
const SCREENS = {
  "/invoices": { title: "Invoices", rows: ["INV-001 Orchard census", "INV-002 Harbour survey"] },
  "/clients": { title: "Clients", rows: ["Northwind", "Contoso"] },
};

export function App() {
  const path = window.location.pathname;
  const screen = SCREENS[path] ?? SCREENS["/invoices"];
  return (
    <div className="shell">
      <nav aria-label="Main">
        <a href="/invoices">Invoices</a> <a href="/clients">Clients</a>
      </nav>
      <main>
        <h1 className="page-title">{screen.title}</h1>
        <ul>
          {screen.rows.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </main>
    </div>
  );
}
