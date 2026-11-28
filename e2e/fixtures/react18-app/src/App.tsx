import { useState } from "react";
import { Button } from "./ui/Button";

export function App() {
  const [rows, setRows] = useState(["Acme Corp"]);
  return (
    <main style={{ fontFamily: "sans-serif", padding: 24 }}>
      <h1>Invoices</h1>
      <ul>
        {rows.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      <Button onClick={() => setRows([...rows, `Client ${rows.length + 1}`])}>Add a client</Button>
    </main>
  );
}
