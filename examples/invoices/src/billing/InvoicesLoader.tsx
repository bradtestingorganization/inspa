import { useInvoices } from "../data/useInvoices.js";
import { InvoicesPage, type PageState } from "./InvoicesPage.js";
import "./InvoicesLoader.css";

/** The Invoices page while its data is on the way (rendered by InvoicesPage, see its `loading`). */
export function InvoicesLoading() {
  return <InvoicesPage loading />;
}

/**
 * Fetches the invoices (`GET /api/invoices`) and renders the page: loading while the
 * request is out, the error state when it fails, the table when it answers. The
 * declared `?state=empty|error` states render without a request.
 */
export function InvoicesRoute({ state = "normal" }: { state?: PageState }) {
  const load = useInvoices(state === "normal");
  if (state !== "normal") return <InvoicesPage state={state} />;
  if (load.status === "loading") return <InvoicesLoading />;
  if (load.status === "error") return <InvoicesPage state="error" />;
  return <InvoicesPage state="normal" invoices={load.invoices} />;
}
