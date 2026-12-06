import { useEffect, useState } from "react";
import { InvoicesRoute } from "./billing/InvoicesLoader.js";
import { parsePageState } from "./billing/InvoicesPage.js";
import { PageHeader } from "./layout/PageHeader.js";
import { navItems, Sidebar } from "./layout/Sidebar.js";
import "./App.css";

/** Unknown paths (including "/") land on the Invoices page. */
function normalize(path: string): string {
  return navItems.some((i) => i.href === path) ? path : "/invoices";
}

export function App() {
  const [path, setPath] = useState(() => normalize(window.location.pathname));
  // Only so a popstate that changes just the query (e.g. `?state=empty`) re-renders.
  const [, setSearch] = useState(() => window.location.search);

  useEffect(() => {
    // Keep the query string (e.g. `?state=empty`) when normalizing the path.
    if (window.location.pathname !== path) window.history.replaceState(null, "", path + window.location.search);
    const onPop = () => {
      setPath(normalize(window.location.pathname));
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Only on mount: later navigations push their own history entries.
  }, []);

  const navigate = (href: string) => {
    if (href !== path) window.history.pushState(null, "", href);
    setPath(href);
  };

  // Demo states for design work: `?state=empty|error`, re-read on every navigation (the demo has
  // no data layer; Inspa's Data row switches them, #291).
  const pageState = parsePageState(window.location.search);
  const label = navItems.find((i) => i.href === path)?.label ?? "";
  return (
    <div className="app">
      <Sidebar currentPath={path} onNavigate={navigate} />
      <main className="app__main">
        {path === "/invoices" ? (
          <InvoicesRoute state={pageState} />
        ) : path === "/settings" ? (
          <>
            <PageHeader title={label} subtitle="Manage your workspace and billing preferences." />
            <div className="settings">
              <section className="settings__section">
                <h2 className="settings__title">Workspace</h2>
                <dl className="settings__list">
                  <div className="settings__row">
                    <dt className="settings__label">Business name</dt>
                    <dd className="settings__value">Ledgerly Studio</dd>
                  </div>
                  <div className="settings__row">
                    <dt className="settings__label">Currency</dt>
                    <dd className="settings__value">USD ($)</dd>
                  </div>
                </dl>
              </section>
              <section className="settings__section">
                <h2 className="settings__title">Billing</h2>
                <dl className="settings__list">
                  <div className="settings__row">
                    <dt className="settings__label">Payment terms</dt>
                    <dd className="settings__value">Net 30</dd>
                  </div>
                  <div className="settings__row">
                    <dt className="settings__label">Invoice reminders</dt>
                    <dd className="settings__value">3 days before due date</dd>
                  </div>
                </dl>
              </section>
            </div>
          </>
        ) : (
          <>
            <PageHeader title="Inventory" subtitle="Track stock levels for the items you bill for." />
            <div className="inventory-summary">
              <div className="inventory-summary__item">
                <span className="inventory-summary__label">Total items</span>
                <span className="inventory-summary__value">4</span>
              </div>
              <div className="inventory-summary__item">
                <span className="inventory-summary__label">Low stock</span>
                <span className="inventory-summary__value">1</span>
              </div>
              <div className="inventory-summary__item">
                <span className="inventory-summary__label">Out of stock</span>
                <span className="inventory-summary__value">1</span>
              </div>
            </div>
            <div className="inventory">
              <table className="inventory__table">
                <thead>
                  <tr>
                    <th className="inventory__th">Item</th>
                    <th className="inventory__th">SKU</th>
                    <th className="inventory__th inventory__th--num">Quantity</th>
                    <th className="inventory__th">Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="inventory__row">
                    <td className="inventory__td inventory__name">Brand identity kit</td>
                    <td className="inventory__td inventory__sku">KIT-001</td>
                    <td className="inventory__td inventory__td--num">42</td>
                    <td className="inventory__td">
                      <span className="inventory__badge inventory__badge--ok">In stock</span>
                    </td>
                  </tr>
                  <tr className="inventory__row">
                    <td className="inventory__td inventory__name">Website template</td>
                    <td className="inventory__td inventory__sku">WEB-014</td>
                    <td className="inventory__td inventory__td--num">18</td>
                    <td className="inventory__td">
                      <span className="inventory__badge inventory__badge--ok">In stock</span>
                    </td>
                  </tr>
                  <tr className="inventory__row">
                    <td className="inventory__td inventory__name">Printed stationery set</td>
                    <td className="inventory__td inventory__sku">PRT-207</td>
                    <td className="inventory__td inventory__td--num">3</td>
                    <td className="inventory__td">
                      <span className="inventory__badge inventory__badge--low">Low stock</span>
                    </td>
                  </tr>
                  <tr className="inventory__row">
                    <td className="inventory__td inventory__name">Packaging mockup</td>
                    <td className="inventory__td inventory__sku">PKG-330</td>
                    <td className="inventory__td inventory__td--num">0</td>
                    <td className="inventory__td">
                      <span className="inventory__badge inventory__badge--out">Out of stock</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
