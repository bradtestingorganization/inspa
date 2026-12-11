import { Card } from "../components/Card.js";
import { formatAmount, invoices, type InvoiceStatus } from "../data/invoices.js";
import { PageHeader } from "../layout/PageHeader.js";
import "./DashboardPage.css";

const STATUSES: InvoiceStatus[] = ["Overdue", "Pending", "Paid"];

/** The Dashboard route (/dashboard): totals by status, from the same fixtures as Invoices (SR-7, #1137). */
export function DashboardPage() {
  const of = (status: InvoiceStatus) => invoices.filter((i) => i.status === status);
  return (
    <>
      <PageHeader title="Dashboard" subtitle={`${invoices.length} invoices this period`} />
      <div className="dashboard__stats">
        {STATUSES.map((status) => {
          const list = of(status);
          return (
            <Card key={status} className="dashboard__stat">
              <span className="dashboard__label">{status}</span>
              <strong className="dashboard__value">{formatAmount(list.reduce((sum, i) => sum + i.amountCents, 0))}</strong>
              <span className="dashboard__meta">{list.length === 1 ? "1 invoice" : `${list.length} invoices`}</span>
            </Card>
          );
        })}
      </div>
    </>
  );
}
