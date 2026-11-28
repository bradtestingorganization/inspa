"use client";

import { useState, type ReactNode } from "react";

// A Client Component that takes `children`: whatever the server page puts inside it was rendered
// on the server and arrives here already made.
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="disclosure">
      <button type="button" className="disclosure-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {title}
      </button>
      <div className="disclosure-panel" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
