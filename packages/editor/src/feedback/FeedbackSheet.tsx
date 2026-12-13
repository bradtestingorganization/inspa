/**
 * The Send feedback sheet (FB-2, #1535; master doc › PM-Specs-FB, V3-11 SF-1 sheet anatomy). What happened, in the
 * person's words; the redacted diagnostics the daemon built (FB-1), on by default, the full text one click away and
 * editable; Open in GitHub. Every word that leaves is on screen first, and it leaves only as the browser tab the person
 * opens: GitHub's form shows it again before anything is posted.
 */
import { useEffect, useMemo, useState } from "react";
import "./feedback.css";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDocApi, useSession, useViewApi } from "../stores.js";
import { useFramesStore } from "../frames/facts.js";
import { toast } from "../surfaces/toasts.js";
import {
  composeFeedback,
  diagnosticsOf,
  doingOf,
  frameCrashesToOffer,
  offerCrash,
  readCrashReports,
  setFeedbackStart,
  PASTE_LINE,
  CRASH_TOAST,
  CRASH_TOAST_ACTION,
  takeFeedbackStart,
  type FeedbackReportView,
  type FeedbackStart,
} from "./feedback.js";

/** What the sheet says when inspa itself is not answering, so it has no diagnostics to add. */
export const NO_DAEMON = "inspa isn't answering, so it can't add its diagnostics. What you write here still goes.";

export function FeedbackSheet({ onClose, closing }: { onClose: () => void; closing?: boolean }) {
  const c = useCommands();
  // A crash's Send report opens the sheet on that crash's report; the menu opens plain feedback.
  const [start] = useState(() => takeFeedbackStart());
  const crash = start.crash ?? null;
  const kind = crash ? "crash" : "feedback";
  const [report, setReport] = useState<FeedbackReportView | null>(crash);
  const [failed, setFailed] = useState<string | null>(null);
  const [doing, setDoing] = useState(start.doing ?? "");
  const [include, setInclude] = useState(true);
  const [diagnostics, setDiagnostics] = useState(() => (crash ? diagnosticsOf(crash.body) : ""));
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (crash || !c.loadFeedback) return;
    let live = true;
    c.loadFeedback().then(
      (r) => {
        if (!live) return;
        setReport(r);
        setDiagnostics(diagnosticsOf(r.body));
        const said = doingOf(r.body);
        if (said) setDoing((d) => d || said);
      },
      // A fetch that never reached inspa (the daemon-lost banner's Send report) says so plainly, not "Failed to fetch".
      (e: Error) => live && setFailed(e instanceof TypeError ? NO_DAEMON : e.message || "inspa could not read its diagnostics"),
    );
    return () => {
      live = false;
    };
  }, [c, crash]);

  const issue = useMemo(() => composeFeedback(kind, report ?? { title: "" }, doing, diagnostics, include), [kind, report, doing, diagnostics, include]);
  const lines = diagnostics ? diagnostics.split("\n").length : 0;

  const send = async () => {
    if (busy || !c.openFeedback) return;
    setBusy(true);
    try {
      const opened = await c.openFeedback(issue.title, issue.body);
      setCopied(Boolean(opened && opened.copied));
      setSent(true);
    } catch (e) {
      setFailed((e as Error).message || "Could not open GitHub");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      size="md"
      title={kind === "crash" ? "Send report" : "Send feedback"}
      subtitle="You see every word before it leaves. GitHub shows it again before anything is posted."
      onClose={onClose}
      closing={closing}
      testId="sheet-feedback"
      footer={
        <>
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            {sent ? "Done" : "Cancel"}
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            aria-disabled={busy || !c.openFeedback || undefined}
            onClick={() => void send()}
            data-testid="feedback-open"
          >
            {busy ? "Opening…" : "Open in GitHub"}
          </button>
        </>
      }
    >
      <div className="ed-fb" data-testid="feedback-sheet">
        <label className="ed-fb-field">
          <b>{kind === "crash" ? "What were you doing?" : "What happened"}</b>
          <textarea
            className="ip-kit-input"
            rows={4}
            value={doing}
            autoFocus
            onChange={(e) => setDoing(e.target.value)}
            placeholder="What you were doing, what you expected, what happened"
            data-testid="feedback-doing"
          />
        </label>
        <label className="ed-li ed-li--static">
          <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} data-testid="feedback-include" />
          <span>
            Include diagnostics
            <span className="ed-quiet">
              {" "}
              · inspa version, OS, framework{kind === "crash" ? ", the error" : ", inspa doctor"}. Home paths, keys and tokens are taken out.
            </span>
          </span>
        </label>
        {include && (
          <details className="ed-fb-field" data-testid="feedback-details">
            <summary className="ed-quiet ed-fb-sum">
              {report
                ? `Show the full text (${lines} ${lines === 1 ? "line" : "lines"}, editable)`
                : failed
                  ? "No diagnostics to add"
                  : "Reading diagnostics…"}
            </summary>
            <textarea
              className="ip-kit-input ed-mono"
              rows={12}
              value={diagnostics}
              spellCheck={false}
              aria-label="Diagnostics"
              onChange={(e) => setDiagnostics(e.target.value)}
              data-testid="feedback-diagnostics"
            />
          </details>
        )}
        {failed && (
          <span className="ed-quiet" role="alert" data-testid="feedback-error">
            {failed}
          </span>
        )}
        {sent && (
          <span className="ed-quiet" role="status" data-testid="feedback-sent">
            Opened in your browser. Nothing is posted until you submit it there.
          </span>
        )}
        {sent && copied && (
          <span className="ed-quiet" role="status" data-testid="feedback-pasted">
            {PASTE_LINE}
          </span>
        )}
      </div>
    </Sheet>
  );
}

/**
 * The crash toast (FB-2): on mount and each time inspa comes back after it was gone (the daemon restarted), asks once
 * for a crash to offer, and watches the frames for one that crashes. Ask: "inspa hit a problem · Send report"; Never:
 * nothing. Renders nothing.
 */
export function CrashOffer() {
  const c = useCommands();
  const view = useViewApi();
  const gone = useSession((s) => Boolean(s.banners?.disconnected));
  const frames = useFramesStore();
  const doc = useDocApi();
  // A frame crash (FB-2): with Ask, the same toast once per frame and error, opening the sheet on the frame's error.
  // Read at each change, so a choice of Never made after mount holds; nothing is asked of the daemon.
  useEffect(() => {
    if (!c.loadFeedback) return;
    const offered = new Set<string>();
    const nameOf = (id: string) => doc.getState().frames.find((f) => f.id === id)?.name ?? "this screen";
    const check = () => {
      if (readCrashReports() === "never") return;
      for (const start of frameCrashesToOffer(frames.getState().frames, nameOf, offered))
        toast(CRASH_TOAST, { action: { label: CRASH_TOAST_ACTION, run: () => openFeedbackSheet(view, start) } });
    };
    check();
    return frames.subscribe(check);
  }, [c, view, frames, doc]);
  useEffect(() => {
    if (gone) return;
    void offerCrash(
      c.loadCrash,
      (text, action) => toast(text, { action }),
      (start) => openFeedbackSheet(view, start),
    );
  }, [c, view, gone]);
  return null;
}

/** Opens the Send feedback sheet on `start` (a crash, or words for What happened). */
export function openFeedbackSheet(view: ReturnType<typeof useViewApi>, start: FeedbackStart = {}): void {
  setFeedbackStart(start);
  view.getState().openSheet("feedback");
}
