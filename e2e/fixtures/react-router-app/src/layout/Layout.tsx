import { Outlet } from "react-router";
import { Sidebar } from "./Sidebar.js";

/** The layout route: the Sidebar every screen shares, and the screen itself in <Outlet>. */
export function Layout() {
  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif" }}>
      <Sidebar />
      <main style={{ flex: 1, padding: 32 }}>
        <Outlet />
      </main>
    </div>
  );
}
