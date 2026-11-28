import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./styles.css";

export const metadata: Metadata = { title: "Harbor Supply orders" };

// The app as its owner wrote it: no Inspa import. The compat harness runs it as it is in
// zero-config mode and swaps in plugin/layout.tsx for plugin mode (compat.json). The layout
// the fixture measures is the nested one, app/(desk)/layout.tsx, which is the same in both modes.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
