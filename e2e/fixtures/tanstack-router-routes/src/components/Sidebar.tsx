import { Link } from "@tanstack/react-router";

const items = [
  { to: "/", label: "Home" },
  { to: "/invoices", label: "Invoices" },
  { to: "/reports", label: "Reports" },
];

/** Shared by every screen through the root route (src/routes/__root.tsx). */
export function Sidebar() {
  return (
    <nav aria-label="Main" style={{ width: 200, padding: 24, borderRight: "1px solid currentColor" }}>
      <strong>Ledger</strong>
      <ul style={{ listStyle: "none", padding: 0 }}>
        {items.map((item) => (
          <li key={item.to}>
            <Link to={item.to}>{item.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
