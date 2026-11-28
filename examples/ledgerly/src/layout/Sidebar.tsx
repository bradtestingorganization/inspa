import { useState } from "react";
import { HelpIcon } from "../components/icons/HelpIcon.js";
import "./Sidebar.css";

export interface NavItem {
  href: string;
  label: string;
}

export const navItems: NavItem[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/invoices", label: "Invoices" },
  { href: "/customers", label: "Customers" },
  { href: "/settings", label: "Settings" },
];

export interface SidebarProps {
  currentPath: string;
  onNavigate: (href: string) => void;
}

export function Sidebar({ currentPath, onNavigate }: SidebarProps) {
  // A small disclosure (#368): its open state is styled through `[aria-expanded="true"]`.
  const [helpOpen, setHelpOpen] = useState(false);
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">Ledgerly</div>
      <nav aria-label="Main">
        <ul className="sidebar__list">
          {navItems.map((item) => {
            const active = item.href === currentPath;
            return (
              <li key={item.href}>
                <a
                  href={item.href}
                  className={active ? "sidebar__link sidebar__link--active" : "sidebar__link"}
                  aria-current={active ? "page" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(item.href);
                  }}
                >
                  {item.label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="sidebar__help">
        <button
          type="button"
          className="sidebar__toggle"
          aria-expanded={helpOpen}
          aria-controls="sidebar-help"
          onClick={() => setHelpOpen((open) => !open)}
        >
          <span className="sidebar__chevron" aria-hidden="true">
            ›
          </span>
          <HelpIcon className="sidebar__icon" aria-hidden="true" />
          Help
        </button>
        <p id="sidebar-help" className="sidebar__help-text" hidden={!helpOpen}>
          Questions about an invoice? Ask your account manager.
        </p>
      </div>
    </aside>
  );
}
