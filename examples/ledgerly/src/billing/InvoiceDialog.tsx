import { useEffect, useRef, useState } from "react";
import "../components/Button.css"; // Plain .btn buttons, not the Button component: tests and agent prompts pin its four uses.
import { StatusPill } from "../components/StatusPill.js";
import { Toast } from "../components/Toast.js";
import { formatAmount, formatDue, type Invoice } from "../data/invoices.js";
import "./InvoiceDialog.css";

const OPEN_EVENT = "ledgerly:open-invoice";
const TOAST_MS = 2500;

/**
 * Opens the invoice dialog on `invoice` (a click on its row in InvoiceTable). An event rather than lifted state, so
 * InvoicesPage and InvoiceTable keep their lines: e2e specs address their elements by file:line:col.
 */
export function openInvoice(invoice: Invoice): void {
  window.dispatchEvent(new CustomEvent<Invoice>(OPEN_EVENT, { detail: invoice }));
}

/**
 * The invoice dialog and its toasts (#1888, for MO-3 #1753 enter and exit on the demo):
 * - a real `<dialog className="invoice-dialog">`, always in the page and opened with showModal(), so CSS sees it
 *   open and close;
 * - the "Saved" toast, hidden by CSS (`hidden`) rather than unmounted, so an exit can play;
 * - the "Link copied" toast, which React unmounts (`{copied && …}`): the case where an exit can't be set.
 * No motion yet: inspa writes it (POST /api/motion).
 */
export function InvoiceDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onOpen = (e: Event) => setInvoice((e as CustomEvent<Invoice>).detail);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (invoice && !d.open) d.showModal?.();
    else if (!invoice && d.open) d.close?.();
  }, [invoice]);

  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), TOAST_MS);
    return () => clearTimeout(t);
  }, [saved]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), TOAST_MS);
    return () => clearTimeout(t);
  }, [copied]);

  const save = () => {
    setInvoice(null);
    setSaved(true);
  };
  const copyLink = () => {
    if (invoice) void navigator.clipboard?.writeText(`${window.location.origin}/invoices#${invoice.id}`).catch(() => {});
    setCopied(true);
  };

  return (
    <>
      <dialog ref={ref} className="invoice-dialog" aria-labelledby="invoice-dialog-title" onClose={() => setInvoice(null)}>
        {invoice && (
          <div className="invoice-dialog__body">
            <div className="invoice-dialog__head">
              <div>
                <h2 id="invoice-dialog-title" className="invoice-dialog__title">
                  {invoice.customer}
                </h2>
                <div className="invoice-dialog__id">{invoice.id}</div>
              </div>
              <StatusPill status={invoice.status} />
            </div>
            <dl className="invoice-dialog__facts">
              <dt>Amount</dt>
              <dd className="invoice-dialog__amount">{formatAmount(invoice.amountCents)}</dd>
              <dt>Due</dt>
              <dd>{formatDue(invoice.due)}</dd>
            </dl>
            <div className="invoice-dialog__actions">
              <button type="button" className="btn btn--secondary" onClick={copyLink}>
                Copy link
              </button>
              <button type="button" className="btn btn--secondary" onClick={() => setInvoice(null)}>
                Close
              </button>
              <button type="button" className="btn btn--primary" onClick={save}>Save</button>
            </div>
          </div>
        )}
      </dialog>
      <Toast open={saved}>Saved</Toast>
      {copied && <div className="copied-toast" role="status">Link copied</div>}
    </>
  );
}
