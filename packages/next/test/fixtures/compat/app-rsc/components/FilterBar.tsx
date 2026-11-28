"use client";

import { useState } from "react";

// A client island inside the server page: it keeps state in the browser.
export function FilterBar({ statuses }: { statuses: string[] }) {
  const [picked, setPicked] = useState("all");
  return (
    <div className="filters" role="group" aria-label="Filter orders">
      <span className="filters-label">Show</span>
      {["all", ...statuses].map((status) => (
        <button key={status} type="button" className="filter" aria-pressed={picked === status} onClick={() => setPicked(status)}>
          {status}
        </button>
      ))}
      <output className="filters-picked">Showing {picked}</output>
    </div>
  );
}
