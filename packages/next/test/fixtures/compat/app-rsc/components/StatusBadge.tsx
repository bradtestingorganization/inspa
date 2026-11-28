import type { OrderStatus } from "../lib/orders";

const LABEL: Record<OrderStatus, string> = { open: "Open", packed: "Packed", shipped: "Shipped" };

// A Server Component with no state: one element, used by the table and by the order page.
export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge badge-${status}`}>{LABEL[status]}</span>;
}
