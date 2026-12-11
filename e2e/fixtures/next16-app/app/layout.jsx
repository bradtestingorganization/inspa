// The shell: the root layout every screen renders in (App Router), no Inspa plugin.
export const metadata = { title: "Studio invoices" };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <nav aria-label="Main">
            <a href="/invoices">Invoices</a> <a href="/clients">Clients</a>
          </nav>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
