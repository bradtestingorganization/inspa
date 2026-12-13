import { StatusPill } from "../components/StatusPill.js";
import { formatAmount, formatDue, type Invoice } from "../data/invoices.js";
import "./InvoiceTable.css";

export interface InvoiceTableProps {
  invoices: Invoice[]; /** A click on a row opens that invoice (#1888). */ onOpen?: (invoice: Invoice) => void;
}

export function InvoiceTable({ invoices, onOpen }: InvoiceTableProps) {
  return (
    <table className="invoice-table">
      <thead>
        <tr>
          <th scope="col">Customer</th>
          <th scope="col" className="invoice-table__num">
            Amount
          </th>
          <th scope="col">Due</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id} className={onOpen ? "invoice-table__row--open" : undefined} onClick={onOpen && (() => onOpen(inv))}>
            <td>
              <div className="invoice-table__customer">{inv.customer}</div>
              <div className="invoice-table__id">{inv.id}</div>
            </td>
            <td className="invoice-table__num">{formatAmount(inv.amountCents)}</td>
            <td>{formatDue(inv.due)}</td>
            <td>
              <StatusPill status={inv.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
