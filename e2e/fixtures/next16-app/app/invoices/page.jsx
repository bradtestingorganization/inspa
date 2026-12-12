"use client";

// A Client Component, so its heading carries a source a direct edit can change (/clients stays a Server Component).
export default function InvoicesPage() {
  return (
    <>
      <h1 className="page-title">Invoices</h1>
      <ul>
        <li>INV-001 Orchard census</li>
        <li>INV-002 Harbour survey</li>
      </ul>
    </>
  );
}
