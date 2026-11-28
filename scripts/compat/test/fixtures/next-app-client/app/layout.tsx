import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./styles.css";

export const metadata: Metadata = { title: "Studio projects" };

// The app as its owner wrote it: no Inspa import. The compat harness runs it as it is in
// zero-config mode and swaps in plugin/layout.tsx for plugin mode (compat.json).
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
