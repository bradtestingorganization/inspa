import type { Metadata } from "next";
import type { ReactNode } from "react";
import { InspaScript } from "@inspa/next/client";
import "./styles.css";

export const metadata: Metadata = { title: "Studio projects" };

// Plugin mode only: the compat harness copies this over app/layout.tsx and links @inspa/next.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <InspaScript />
      </body>
    </html>
  );
}
