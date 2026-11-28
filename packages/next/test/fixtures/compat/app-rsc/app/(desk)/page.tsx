import { Suspense } from "react";
import { Disclosure } from "../../components/Disclosure";
import { FilterBar } from "../../components/FilterBar";
import { OrderTable } from "../../components/OrderTable";
import { ShippingNotes } from "../../components/ShippingNotes";
import { Totals } from "../../components/Totals";
import { getOrders } from "../../lib/orders";
import { requestRestock } from "./actions";

// An async Server Component: it awaits its data, then renders
//   - its own host elements (the heading, the lede, the restock form),
//   - an async Server Component (OrderTable) and a slower one behind Suspense (Totals),
//   - a client island (FilterBar), and
//   - a Server Component handed to a Client Component as `children` (ShippingNotes in Disclosure).
export default async function OrdersPage() {
  const orders = await getOrders();
  const open = orders.filter((order) => order.status === "open").length;
  return (
    <main className="page">
      <h1>Orders desk</h1>
      <p className="lede">
        {orders.length} orders, {open} still open.
      </p>
      <FilterBar statuses={["open", "packed", "shipped"]} />
      <OrderTable orders={orders} />
      <Suspense fallback={<p className="pending">Adding up…</p>}>
        <Totals />
      </Suspense>
      <Disclosure title="Shipping notes">
        <ShippingNotes />
      </Disclosure>
      <form action={requestRestock} className="restock">
        <label htmlFor="sku">Restock a part</label>
        <input id="sku" name="sku" placeholder="SKU" />
        <button type="submit">Request restock</button>
      </form>
    </main>
  );
}
