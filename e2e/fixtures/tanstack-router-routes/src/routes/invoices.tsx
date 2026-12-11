import { createFileRoute } from "@tanstack/react-router";

const invoices = [
  { id: "inv-1", client: "Acme", amount: "$1,200", status: "Overdue" },
  { id: "inv-2", client: "Globex", amount: "$860", status: "Paid" },
  { id: "inv-3", client: "Initech", amount: "$2,410", status: "Overdue" },
];

/** /invoices: the table the SR acceptance prompt edits. */
function InvoicesPage() {
  return (
    <section>
      <h1>Invoices</h1>
      <table>
        <thead>
          <tr>
            <th>Client</th>
            <th>Amount</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((inv) => (
            <tr key={inv.id}>
              <td>{inv.client}</td>
              <td>{inv.amount}</td>
              <td>{inv.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export const Route = createFileRoute("/invoices")({ component: InvoicesPage });
