import Head from "next/head";
import { formatPrice } from "../lib/format";

export default function Home({ price }) {
  return (
    <>
      <Head>
        <title>Shop</title>
      </Head>
      <main className="home">
        <h1>Today: {formatPrice(price)}</h1>
      </main>
    </>
  );
}
