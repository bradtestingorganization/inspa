// The app's data. Every read is async and takes a moment, as a database or an API would, so the
// components that await it are real async Server Components. Nothing here depends on the clock or
// on chance: the page must read the same on every load (the standalone check compares its text).
export type OrderStatus = "open" | "packed" | "shipped";

export interface Order {
  id: string;
  customer: string;
  items: number;
  total: number;
  status: OrderStatus;
}

const ORDERS: Order[] = [
  { id: "1042", customer: "Pilot Chandlery", items: 12, total: 486, status: "open" },
  { id: "1043", customer: "Northside Marina", items: 3, total: 129, status: "packed" },
  { id: "1044", customer: "Gull Rock Ferries", items: 27, total: 1310, status: "shipped" },
];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function getOrders(): Promise<Order[]> {
  await wait(20);
  return ORDERS;
}

export async function getOrder(id: string): Promise<Order | undefined> {
  await wait(20);
  return ORDERS.find((order) => order.id === id);
}

export async function getTotals(): Promise<{ orders: number; items: number; revenue: number }> {
  // Slower than the page: this is what the Suspense boundary streams in.
  await wait(150);
  return {
    orders: ORDERS.length,
    items: ORDERS.reduce((sum, order) => sum + order.items, 0),
    revenue: ORDERS.reduce((sum, order) => sum + order.total, 0),
  };
}

export async function getShippingNotes(): Promise<string[]> {
  await wait(20);
  return ["Ferries sail on Tuesday and Friday.", "Pallets over 400 kg go by road."];
}
