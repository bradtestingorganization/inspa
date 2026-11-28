import Link from "next/link";

export default function Page() {
  return (
    <section className="hero">
      <p>Welcome</p>
      <Link href="/pricing">Pricing</Link>
    </section>
  );
}
