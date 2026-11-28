import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "../../../../components/StatusBadge";
import { getOrder } from "../../../../lib/orders";

// A dynamic route, also an async Server Component: `params` is a promise in Next 15.
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await getOrder(id);
  if (!order) notFound();
  return (
    <main className="page">
      <h1 className="order-title">Order {order.id}</h1>
      <p className="order-customer">{order.customer}</p>
      <StatusBadge status={order.status} />
      <Link href="/" className="back-link">
        All orders
      </Link>
    </main>
  );
}
