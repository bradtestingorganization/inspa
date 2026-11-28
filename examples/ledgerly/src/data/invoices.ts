/**
 * Seeded fixture data. The demo makes one same-origin request for it, `GET /api/invoices`,
 * answered by its own dev / preview server (vite.config.ts), never the network.
 * Deliberately includes edge cases designers hit in real data: a very long
 * customer name (INV-1053), a seven-figure amount (INV-1049, $1,234,567.89),
 * and every status.
 */
export type InvoiceStatus = "Paid" | "Pending" | "Overdue";

export interface Invoice {
  id: string;
  customer: string;
  /** Amount in cents, to avoid float rounding. */
  amountCents: number;
  /** ISO date (YYYY-MM-DD). */
  due: string;
  status: InvoiceStatus;
}

export const invoices: Invoice[] = [
  { id: "INV-1042", customer: "Northwind Traders", amountCents: 1_250_000, due: "2026-11-01", status: "Paid" },
  { id: "INV-1043", customer: "Acme Robotics", amountCents: 482_050, due: "2026-11-08", status: "Pending" },
  { id: "INV-1044", customer: "Globex Corporation", amountCents: 2_990_000, due: "2026-10-20", status: "Overdue" },
  { id: "INV-1045", customer: "Initech", amountCents: 75_000, due: "2026-11-12", status: "Pending" },
  { id: "INV-1046", customer: "Umbrella Health", amountCents: 1_830_499, due: "2026-10-28", status: "Paid" },
  { id: "INV-1047", customer: "Stark Logistics", amountCents: 640_000, due: "2026-10-15", status: "Overdue" },
  { id: "INV-1048", customer: "Wayne Studios", amountCents: 320_075, due: "2026-11-20", status: "Pending" },
  { id: "INV-1049", customer: "Hooli Cloud", amountCents: 123_456_789, due: "2026-10-31", status: "Paid" },
  { id: "INV-1050", customer: "Pied Piper", amountCents: 98_900, due: "2026-11-03", status: "Overdue" },
  { id: "INV-1051", customer: "Soylent Foods", amountCents: 215_000, due: "2026-11-25", status: "Pending" },
  { id: "INV-1052", customer: "Vandelay Industries", amountCents: 1_100_000, due: "2026-10-30", status: "Paid" },
  { id: "INV-1053", customer: "Cyberdyne Systems International Advanced Robotics & Neural Networks Holdings, LLC", amountCents: 760_320, due: "2026-11-15", status: "Pending" },
];

export function formatAmount(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export function formatDue(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)),
  );
}
