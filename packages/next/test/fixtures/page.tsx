import Link from "next/link";

export default function Page() {
  return (
    <main className="home">
      <h1>Invoices</h1>
      <Link href="/new">New invoice</Link>
    </main>
  );
}
