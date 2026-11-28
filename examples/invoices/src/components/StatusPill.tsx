import type { InvoiceStatus } from "../data/invoices.js";
import "./StatusPill.css";

/** What each status reads as on screen (the status value itself stays the data key). */
const STATUS_LABEL: Record<InvoiceStatus, string> = {
  Paid: "Paid",
  Pending: "Pending",
  Overdue: "Overdue",
};

export interface StatusPillProps {
  status: InvoiceStatus;
}

export function StatusPill({ status }: StatusPillProps) {
  return <span className={`pill pill--${status.toLowerCase()}`}>{STATUS_LABEL[status]}</span>;
}
