import { getTotals } from "../lib/orders";

// An async Server Component that is slower than the page: the Suspense boundary around it
// shows its fallback first and React streams this in.
export async function Totals() {
  const totals = await getTotals();
  return (
    <dl className="totals">
      <dt>Items</dt>
      <dd className="totals-items">{totals.items}</dd>
      <dt>Revenue</dt>
      <dd className="totals-revenue">${totals.revenue}</dd>
    </dl>
  );
}
