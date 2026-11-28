import type { Metadata } from "next";
import type { ReactNode } from "react";
import { InspaScript } from "@inspa/next/client";
import "./styles.css";

export const metadata: Metadata = { title: "Harbor Supply orders" };

// Plugin mode only: the compat harness copies this over app/layout.tsx and puts @inspa/next in node_modules.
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
