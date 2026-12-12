import { invoices } from "./data.js";

/** Totals above the table. */
export function Summary() {
  const due = invoices.filter((i) => i.status !== "Paid").reduce((sum, i) => sum + i.amount, 0);
  return (
    <section aria-label="Summary">
      <p>
        {invoices.length} invoices, ${due} outstanding
      </p>
    </section>
  );
}
