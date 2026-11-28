import type { AppProps } from "next/app";
import { InspaScript } from "@inspa/next/client";
import "../styles.css";

// Plugin mode only: the compat harness copies this over pages/_app.tsx and links @inspa/next.
// It lives outside pages/ because every file in pages/ is a route.
export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <Component {...pageProps} />
      <InspaScript />
    </>
  );
}
