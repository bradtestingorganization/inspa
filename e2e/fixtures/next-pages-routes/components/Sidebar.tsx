import Link from "next/link";

const items = [
  { href: "/", label: "Home" },
  { href: "/invoices", label: "Invoices" },
  { href: "/reports", label: "Reports" },
];

/** Shared by every screen through pages/_app.tsx. */
export function Sidebar() {
  return (
    <nav aria-label="Main" style={{ width: 200, padding: 24, borderRight: "1px solid currentColor" }}>
      <strong>Ledger</strong>
      <ul style={{ listStyle: "none", padding: 0 }}>
        {items.map((item) => (
          <li key={item.href}>
            <Link href={item.href}>{item.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
