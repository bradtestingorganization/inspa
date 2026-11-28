import Link from "next/link";
import type { Order } from "../lib/orders";
import { getShippingNotes } from "../lib/orders";
import { StatusBadge } from "./StatusBadge";

// An async Server Component: it awaits a second read before it renders the rows.
export async function OrderTable({ orders }: { orders: Order[] }) {
  const notes = await getShippingNotes();
  return (
    <section className="orders" aria-label="Orders">
      <h2>Open and recent</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Customer</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id} className="order-row">
              <td className="order-id">
                <Link href={`/orders/${order.id}`}>{order.id}</Link>
              </td>
              <td className="order-customer">{order.customer}</td>
              <td>
                <StatusBadge status={order.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="table-note">{notes.length} shipping notes apply.</p>
    </section>
  );
}
