/** Help: how things work, what to do when they don't, and reporting a problem. In the editor and on Home alike. */
import "@inspa/kit/sheets.css";
import "./help.css";
import { useEffect, useId, useState } from "react";
import { keyText } from "../keyText.js";
import { CloseIcon, Dialog } from "../settings/Dialog.js";
import type { SetupApi } from "../settings/setupApi.js";
import { reportText, reportUrl, takesReports, withoutHome, type Report } from "./report.js";
import { TOPICS } from "./topics.js";

/** The desktop app hands an address to the browser when its window is sent there; a browser opens a tab. */
function openOutside(url: string): boolean {
  if ("__TAURI__" in window) {
    window.location.assign(url);
    return true;
  }
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return tab !== null;
}

export interface HelpDialogProps {
  api: SetupApi;
  onClose: () => void;
  /** Opens on the report instead. */
  report?: boolean;
  /** What the project is built with, for the report. */
  stack?: string | null;
  /** What an app that stopped printed: goes with the report unless the person takes it out. */
  printed?: string;
  onShortcuts?: () => void;
}

export function HelpDialog({ report = false, ...props }: HelpDialogProps) {
  const [reporting, setReporting] = useState(report);
  return reporting ? (
    <ReportDialog {...props} onBack={report ? undefined : () => setReporting(false)} />
  ) : (
    <Topics {...props} onReport={() => setReporting(true)} />
  );
}

function Head({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="st-line">
      <h2 className="grow">{title}</h2>
      <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
        <CloseIcon />
      </button>
    </div>
  );
}

function Topics({ onClose, onShortcuts, onReport }: HelpDialogProps & { onReport: () => void }) {
  return (
    <Dialog key="help" label="Help" top={92} width={640} onClose={onClose} testId="help">
      <Head title="Help" onClose={onClose} />
      <div className="st-groups hp-body">
        {TOPICS.map((g) => (
          <section key={g.title}>
            <h3 className="st-h3">{g.title}</h3>
            {g.topics.map((t) => (
              <details key={t.q} className="hp-topic" name="help">
                <summary>{t.q}</summary>
                <p className="st-muted">{keyText(t.a)}</p>
              </details>
            ))}
          </section>
        ))}
      </div>
      <div className="st-line">
        {onShortcuts ? (
          <button type="button" className="st-btn" onClick={onShortcuts}>
            Keyboard shortcuts
          </button>
        ) : null}
        <span className="grow" />
        <button type="button" className="st-btn" data-testid="help-report" onClick={onReport}>
          Report a problem
        </button>
      </div>
    </Dialog>
  );
}

function ReportDialog({ api, onClose, onBack, stack, printed }: HelpDialogProps & { onBack: (() => void) | undefined }) {
  const [message, setMessage] = useState("");
  const [about, setAbout] = useState<string | null>(null);
  const [withAbout, setWithAbout] = useState(true);
  const [withPrinted, setWithPrinted] = useState(true);
  const [state, setState] = useState<"writing" | "sending" | "open" | "blocked" | "closed">("writing");
  const [copied, setCopied] = useState<string | null>(null);
  const field = useId();
  useEffect(() => {
    const app = "__TAURI__" in window ? "desktop app" : "in a browser";
    const lines = (version: string, system: string) =>
      [`Inspa ${version}, ${app}`.replace(" ,", ","), system, stack ? `Project: ${stack}` : ""].filter(Boolean).join("\n");
    api.about().then(
      (a) => setAbout(lines(a.version, a.system)),
      () => setAbout(lines("", "")),
    );
  }, [api, stack]);

  const report: Report = { message, about: withAbout ? about : null, printed: withPrinted && printed ? withoutHome(printed) : null };
  const empty = !message.trim();
  const send = async () => {
    setState("sending");
    if (!(await takesReports())) return setState("closed");
    setState(openOutside(reportUrl(report)) ? "open" : "blocked");
  };
  const copy = () =>
    navigator.clipboard.writeText(reportText(report)).then(
      () => setCopied("Copied."),
      () => setCopied("It couldn't be copied. Select the text above instead."),
    );
  const edited = () => {
    setState("writing");
    setCopied(null);
  };
  return (
    <Dialog key="report" label="Report a problem" top={92} width={560} onClose={onClose} testId="report">
      <Head title="Report a problem" onClose={onClose} />
      <div className="hp-body hp-form">
        <label className="st-lab" htmlFor={field}>
          What went wrong?
        </label>
        <textarea
          id={field}
          className="st-in hp-message"
          autoFocus
          rows={4}
          maxLength={3000}
          value={message}
          placeholder="What you did, what you expected, and what happened instead"
          data-testid="report-message"
          onChange={(e) => {
            setMessage(e.target.value);
            edited();
          }}
        />
        <label className="hp-check">
          <input
            type="checkbox"
            checked={withAbout}
            onChange={(e) => {
              setWithAbout(e.target.checked);
              edited();
            }}
          />
          Include Inspa&apos;s version and this computer&apos;s system
        </label>
        {printed ? (
          <label className="hp-check">
            <input
              type="checkbox"
              checked={withPrinted}
              onChange={(e) => {
                setWithPrinted(e.target.checked);
                edited();
              }}
            />
            Include what your app printed. Check it for anything private
          </label>
        ) : null}
        <div>
          <p className="st-lab">What will be sent</p>
          <pre className="st-code hp-sent" tabIndex={0} aria-label="What will be sent" data-testid="report-text">
            {reportText({ ...report, message: empty ? "(What you write above)" : message })}
          </pre>
        </div>
        <p className="st-muted st-small">
          Continue on GitHub opens a page with this text filled in. You need a GitHub account, and nothing is posted until you press the button there. Anyone
          can read it once it is.
        </p>
      </div>
      {state === "closed" ? (
        <p className="st-bad" role="alert">
          Reports can&apos;t be posted on GitHub right now, so nothing was sent. Copy the report and send it to the person who gave you Inspa.
        </p>
      ) : (
        <p className="st-muted st-small" role="status">
          {copied ?? (state === "open" ? "It's open in your browser. Finish it there." : null)}
          {state === "blocked" ? (
            <>
              Your browser stopped the page from opening.{" "}
              <a href={reportUrl(report)} target="_blank" rel="noreferrer">
                Open it here
              </a>
            </>
          ) : null}
        </p>
      )}
      <div className="st-line">
        {onBack ? (
          <button type="button" className="st-btn" onClick={onBack}>
            Back
          </button>
        ) : null}
        <span className="grow" />
        <button type="button" className="st-btn" disabled={empty} data-testid="report-copy" onClick={() => void copy()}>
          Copy
        </button>
        <button type="button" className="st-btn st-btn--primary" disabled={empty || state === "sending"} data-testid="report-send" onClick={() => void send()}>
          Continue on GitHub
        </button>
      </div>
    </Dialog>
  );
}
