import { Card } from "../components/Card.js";
import { formatAmount, invoices } from "../data/invoices.js";
import { PageHeader } from "../layout/PageHeader.js";
import "./CustomersPage.css";

interface Customer {
  name: string;
  invoices: number;
  billedCents: number;
}

/** Every customer the fixtures bill, with their invoice count and total, in fixture order. */
function customers(): Customer[] {
  const byName = new Map<string, Customer>();
  for (const i of invoices) {
    const c = byName.get(i.customer) ?? { name: i.customer, invoices: 0, billedCents: 0 };
    c.invoices++;
    c.billedCents += i.amountCents;
    byName.set(i.customer, c);
  }
  return [...byName.values()];
}

/** The Customers route (/customers): who the fixtures bill (SR-7, #1137). */
export function CustomersPage() {
  const list = customers();
  return (
    <>
      <PageHeader title="Customers" subtitle={`${list.length} customers`} />
      <Card>
        <ul className="customers__list">
          {list.map((c) => (
            <li key={c.name} className="customers__row">
              <span className="customers__name">{c.name}</span>
              <span className="customers__meta">{c.invoices === 1 ? "1 invoice" : `${c.invoices} invoices`}</span>
              <span className="customers__amount">{formatAmount(c.billedCents)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
