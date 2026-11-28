import type { AppProps } from "next/app";
import "../styles.css";

// The app as its owner wrote it: no Inspa import. The compat harness runs it as it is in
// zero-config mode and swaps in plugin/_app.tsx for plugin mode (compat.json).
export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
