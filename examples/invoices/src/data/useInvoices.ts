import { useEffect, useState } from "react";
import type { Invoice } from "./invoices.js";

/** The demo's one data request (#307), served by the dev / preview server (see vite.config.ts). */
export const INVOICES_URL = "/api/invoices";

export type InvoicesLoad = { status: "loading" } | { status: "error" } | { status: "ok"; invoices: Invoice[] };

/**
 * Load the invoices with `fetch`, so the page has a real loading and error state
 * (Inspa's Requests toggles hold or fail this request to show them). With
 * `enabled` false nothing is fetched (the declared `?state=` states need no data).
 */
export function useInvoices(enabled = true): InvoicesLoad {
  const [load, setLoad] = useState<InvoicesLoad>({ status: "loading" });
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    setLoad({ status: "loading" });
    fetch(INVOICES_URL, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as unknown;
        if (!Array.isArray(data)) throw new Error("not a list");
        setLoad({ status: "ok", invoices: data as Invoice[] });
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoad({ status: "error" });
      });
    return () => ac.abort();
  }, [enabled]);
  return load;
}
