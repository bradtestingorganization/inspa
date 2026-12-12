/** The app's sample invoices. */
export interface Invoice {
  id: string;
  client: string;
  amount: number;
  status: "Paid" | "Due" | "Overdue";
}

export const invoices: Invoice[] = [
  { id: "INV-001", client: "Orchard census", amount: 1200, status: "Paid" },
  { id: "INV-002", client: "Harbour survey", amount: 860, status: "Due" },
  { id: "INV-003", client: "Northwind", amount: 2450, status: "Overdue" },
];
