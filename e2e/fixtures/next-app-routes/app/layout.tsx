import type { ReactNode } from "react";
import { Sidebar } from "../components/Sidebar";

/** The root layout: the Sidebar every screen shares, and the screen itself. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif" }}>
          <Sidebar />
          <main style={{ flex: 1, padding: 32 }}>{children}</main>
        </div>
      </body>
    </html>
  );
}
