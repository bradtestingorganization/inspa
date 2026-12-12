import { invoices } from "./data.js";

/** The invoices table. */
export function Invoices() {
  return (
    <table style={{ borderCollapse: "collapse", width: "100%" }}>
      <thead>
        <tr>
          <th style={{ textAlign: "left", fontWeight: 400 }}>Invoice</th>
          <th style={{ textAlign: "left", fontWeight: 400 }}>Client</th>
          <th style={{ textAlign: "right", fontWeight: 400 }}>Amount</th>
          <th style={{ textAlign: "left", fontWeight: 400 }}>Status</th>
        </tr>
      </thead>
      <tbody>
        {invoices.map((i) => (
          <tr key={i.id}>
            <td>{i.id}</td>
            <td>{i.client}</td>
            <td style={{ textAlign: "right" }}>${i.amount}</td>
            <td>{i.status}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
