import type { AppProps } from "next/app";
import { Sidebar } from "../components/Sidebar";

/** The _app shell: the Sidebar every screen shares, and the screen itself. */
export default function App({ Component, pageProps }: AppProps) {
  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif" }}>
      <Sidebar />
      <main style={{ flex: 1, padding: 32 }}>
        <Component {...pageProps} />
      </main>
    </div>
  );
}
