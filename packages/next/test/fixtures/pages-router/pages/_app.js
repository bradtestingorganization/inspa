import "../styles/globals.css";

export default function App({ Component, pageProps }) {
  return (
    <div className="shell">
      <Component {...pageProps} />
    </div>
  );
}
