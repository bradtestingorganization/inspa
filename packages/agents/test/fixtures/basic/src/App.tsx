import { Button } from "./Button";

export function App() {
  return (
    <main className="app">
      <h1>Invoices</h1>
      <section
        className="summary"
        style={{ padding: "var(--space-2)" }}
        aria-label="Summary"
      >
        <p>3 invoices due</p>
        <Button variant="primary" onClick={() => alert("{not a brace}")}>
          Pay all
        </Button>
      </section>
    </main>
  );
}
