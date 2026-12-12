import { Invoices } from "./Invoices.js";
import { Summary } from "./Summary.js";

/** The whole app: one screen, no router and no links. The shell around the Invoices table and its Summary. */
export function App() {
  return (
    <div className="shell" style={{ fontFamily: "system-ui, sans-serif", padding: 32, maxWidth: 880 }}>
      <header>
        <h1>Tally</h1>
        <p>Invoices for this month.</p>
      </header>
      <main style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <Summary />
        <Invoices />
      </main>
    </div>
  );
}
