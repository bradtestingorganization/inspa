import { Button } from "../components/Button.js";
import { Card } from "../components/Card.js";
import { StateMessage } from "../components/StateMessage.js";
import { formatAmount, invoices as fixtureInvoices, type Invoice } from "../data/invoices.js";
import { PageHeader } from "../layout/PageHeader.js";
import { InvoiceTable } from "./InvoiceTable.js";

/** Which state the page renders; picked with `?state=empty|error` (default `normal`). */
export type PageState = "normal" | "empty" | "error";

export function parsePageState(search: string): PageState {
  const value = new URLSearchParams(search).get("state");
  return value === "empty" || value === "error" ? value : "normal";
}

export interface InvoicesPageProps {
  state?: PageState; /** The loaded invoices (#307, see InvoicesLoader.tsx); default the fixtures. */ invoices?: Invoice[]; /** The request is still out (#307, #375). */ loading?: boolean;
}

export function InvoicesPage({ state = "normal", invoices: loaded, loading = false }: InvoicesPageProps) {
  const invoices = state === "normal" && !loading ? (loaded ?? fixtureInvoices) : [];
  const outstanding = invoices.filter((i) => i.status !== "Paid").reduce((sum, i) => sum + i.amountCents, 0);
  const subtitle = loading ? "Loading invoices…"
    : state === "error" ? "Invoices are unavailable" : `${invoices.length} invoices · ${formatAmount(outstanding)} outstanding`;
  return (
    <>
      <PageHeader
        title="Invoices"
        subtitle={subtitle}
        actions={
          <>
            <Button variant="secondary">Export</Button>
            <Button>New invoice</Button>
          </>
        }
      />
      <Card>
        {loading ? <InvoicesLoadingStatus /> : state === "error" ? (
          <StateMessage
            tone="danger"
            title="We couldn't load your invoices"
            description="Something went wrong on our side. Your data is safe; try again in a moment."
            action={<Button variant="secondary">Try again</Button>}
          />
        ) : state === "empty" ? (
          <StateMessage
            title="No invoices yet"
            description="Create your first invoice to start getting paid."
            action={<Button>New invoice</Button>}
          />
        ) : (
          <InvoiceTable invoices={invoices} onOpen={openInvoice} />
        )}
      </Card>
      {/* Summary cards (#429): a small CSS grid (`.invoice-summary` in App.css) for the Inspector's grid controls. */}
      {state === "normal" && !loading && (
        <div className="invoice-summary">
          <div className="invoice-summary__item">
            <span className="invoice-summary__label">Total billed</span>
            <strong className="invoice-summary__value" style={{ fontVariantNumeric: "tabular-nums" }}>{totalOf(invoices)}</strong>
          </div>
          <div className="invoice-summary__item">
            <span className="invoice-summary__label">Awaiting payment</span>
            <strong className="invoice-summary__value">{totalOf(invoices, "Pending")}</strong>
          </div>
          <div className="invoice-summary__item">
            <span className="invoice-summary__label">Collected</span>
            <strong className="invoice-summary__value">{totalOf(invoices, "Paid")}</strong>
          </div>
        </div>
      )}
      {/* The invoice dialog and its toasts (#1888): a row click opens it; MO-3 (#1753) designs their enter and exit. */}
      <InvoiceDialog />
    </>
  );
}

/**
 * The loading state's card body (#307). It renders inside InvoicesPage rather than in a second
 * page component so the page title stays one `<PageHeader title>` literal and an inline edit of
 * it (#337) changes every state at once (#375).
 */
function InvoicesLoadingStatus() {
  return (
    <div className="invoices-loading" role="status" aria-live="polite">
      <span className="invoices-loading__spinner" aria-hidden="true" />
      <span className="invoices-loading__label">Loading invoices…</span>
    </div>
  );
}

/**
 * The summary grid's totals (#429): all invoices, or only those with `status`, formatted.
 */
function totalOf(invoices: Invoice[], status?: Invoice["status"]): string {
  return formatAmount(invoices.filter((i) => !status || i.status === status).reduce((sum, i) => sum + i.amountCents, 0));
}

// Last, not with the imports above: e2e specs address this file's elements by file:line:col (#1888).
import { InvoiceDialog, openInvoice } from "./InvoiceDialog.js";
