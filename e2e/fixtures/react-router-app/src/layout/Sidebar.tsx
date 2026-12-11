import { NavLink } from "react-router";

const items = [
  { to: "/", label: "Home" },
  { to: "/projects", label: "Projects" },
  { to: "/reports", label: "Reports" },
];

/** Shared by every screen through the layout route. */
export function Sidebar() {
  return (
    <nav aria-label="Main" style={{ width: 200, padding: 24, borderRight: "1px solid currentColor" }}>
      <strong>Fieldnotes</strong>
      <ul style={{ listStyle: "none", padding: 0 }}>
        {items.map((item) => (
          <li key={item.to}>
            <NavLink to={item.to} end>
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
