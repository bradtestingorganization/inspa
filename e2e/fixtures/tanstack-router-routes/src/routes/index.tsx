import { createFileRoute } from "@tanstack/react-router";

/** /: the home screen. */
function HomePage() {
  return (
    <section>
      <h1>Home</h1>
      <p>Three invoices are overdue this week.</p>
    </section>
  );
}

export const Route = createFileRoute("/")({ component: HomePage });
