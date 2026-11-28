import { memo, forwardRef, type ReactNode } from "react";
import { Button } from "./Button";

interface Row {
  id: string;
  amount: number;
}

export function InvoiceTable({ rows }: { rows: Row[] }) {
  const renderRow = (row: Row) => (
    <tr key={row.id}>
      <td>{row.amount}</td>
    </tr>
  );
  return (
    <>
      <table className="invoices">
        <tbody>{rows.map(renderRow)}</tbody>
      </table>
      <Button onClick={() => {}}>Pay</Button>
    </>
  );
}

export const Badge = ({ children }: { children: ReactNode }) => <span>{children}</span>;

export const Card = memo(function CardInner() {
  return <section />;
});

export const Field = forwardRef<HTMLInputElement>((props, ref) => <input ref={ref} {...props} />);

export default function () {
  return <div data-inspa-src="custom">kept</div>;
}

function helper() {
  return <em />;
}
