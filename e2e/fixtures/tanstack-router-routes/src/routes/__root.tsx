import { Outlet, createRootRoute } from "@tanstack/react-router";
import { Sidebar } from "../components/Sidebar.js";

/** The root route: the Sidebar every screen shares, and the screen itself in <Outlet>. */
export const Route = createRootRoute({
  component: () => (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif" }}>
      <Sidebar />
      <main style={{ flex: 1, padding: 32 }}>
        <Outlet />
      </main>
    </div>
  ),
});
