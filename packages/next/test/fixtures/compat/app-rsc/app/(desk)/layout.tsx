import Link from "next/link";
import type { ReactNode } from "react";

// A Server Component layout (no "use client"): the bar above every page of the desk and the
// note below it are rendered on the server.
export default function DeskLayout({ children }: { children: ReactNode }) {
  return (
    <div className="desk">
      <header className="topbar">
        <span className="brand">Harbor Supply</span>
        <nav aria-label="Sections">
          <Link href="/" className="nav-link">
            Orders
          </Link>
          <a href="#help" className="help-link">
            Help
          </a>
        </nav>
      </header>
      {children}
      <footer className="foot" id="help">
        <p className="foot-note">Orders are read when the page loads.</p>
      </footer>
    </div>
  );
}
