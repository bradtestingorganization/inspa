import { createFileRoute } from "@tanstack/react-router";

/** /reports: a short summary. */
function ReportsPage() {
  return (
    <section>
      <h1>Reports</h1>
      <p>Revenue is up 12% on last quarter.</p>
    </section>
  );
}

export const Route = createFileRoute("/reports")({ component: ReportsPage });
