/**
 * Send to dev (master doc › E12 Surfaces, C09): the Medium sheet behind the people island's primary button. It shows
 * what would go: the session's changes (all ticked) with the files each touched, a summary for the engineer, the
 * picture before and after, the design check of the ticked changes, and the state of the pull request once one is
 * open, and (DX-15) what was explored when a change made an explore pick real: the takes, the pick, its criteria, reasons
 * and metric, as the PR body says them. The primary action sends the ticked changes: a branch and pull request, or a zip
 * for a draft. Git words (branch, PR, commit) show only with "I ship code" (Decisions, 29 Nov), which also adds Push beside
 * Open pull request: the branch pushed with no pull request, the request one click away (#722, #1067). A change can also
 * be filed as a ticket.
 */
import { useEffect, useState } from "react";
import { handoffScore } from "../runs/check.js";
import { useCommands, useSession, useView } from "../stores.js";
import type { HandoffCheck, HandoffExplored, HandoffInfo, HandoffResult } from "../stores.js";
import { browserNotify, inBackground, prNote, type NotifyCommand } from "../surfaces/notify.js";
import { Sheet } from "./Sheet.js";
import "@inspa/kit/handoff.css";

type Load = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; info: HandoffInfo };

export function HandoffSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const c = useCommands();
  const ship = useView((s) => s.shipCode);
  const sessionSteps = useSession((s) => s.steps);
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [off, setOff] = useState<Set<number>>(new Set());
  const [notes, setNotes] = useState("");
  const [check, setCheck] = useState<HandoffCheck | "loading" | null>(null);
  const [busy, setBusy] = useState<false | "pr" | "zip" | "push">(false);
  const [result, setResult] = useState<HandoffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    c.loadHandoff?.().then(
      (info) => live && setLoad({ s: "ready", info }),
      (e) => live && setLoad({ s: "failed", why: e instanceof Error ? e.message : "Couldn't read the session" }),
    );
    return () => {
      live = false;
    };
  }, []);

  const exclude = [...off].sort((a, b) => a - b);
  const key = exclude.join(",");
  useEffect(() => {
    if (!c.loadHandoffCheck || load.s !== "ready") return;
    let live = true;
    setCheck("loading");
    c.loadHandoffCheck(exclude).then(
      (r) => live && setCheck(r),
      (e) => live && setCheck({ lines: [], error: e instanceof Error ? e.message : "The check couldn't run" }),
    );
    return () => {
      live = false;
    };
  }, [key, load.s]);

  if (load.s !== "ready") {
    return (
      <Sheet size="md" title="Send to dev" onClose={onClose} closing={closing} testId="sheet-send">
        <p className="ed-empty" role={load.s === "failed" ? "alert" : undefined}>
          {load.s === "loading" ? "Reading your changes…" : load.why}
        </p>
      </Sheet>
    );
  }
  const { info } = load;
  const ticked = info.steps.filter((s) => !off.has(s.n));
  const files = [...new Set(ticked.flatMap((s) => s.files))];
  const kind = info.draft ? "zip" : "pr";
  const toggle = (n: number) =>
    setOff((o) => {
      const next = new Set(o);
      if (!next.delete(n)) next.add(n);
      return next;
    });
  // Push ("I ship code" on a repo file; Terms › I ship code, E14 SY-3): the branch alone, the pull request one click away.
  const canPush = ship && !info.draft;
  const send = async (how: "pr" | "zip" | "push" = kind) => {
    if (!c.sendHandoff || busy || ticked.length === 0) return;
    setBusy(how);
    setError(null);
    try {
      const r = await c.sendHandoff({ exclude, notes: notes.trim(), kind: how });
      setResult(r);
      // SF-9: opening a pull request takes a while; one that opens while inspa is in the background says so (only
      // with "I ship code" on). The click brings the window back to this sheet, which still shows the result.
      const note = how === "push" ? undefined : prNote(r, kind, ship);
      if (note && inBackground()) ((c as { notify?: NotifyCommand }).notify ?? browserNotify)(note, () => window.focus());
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Sending didn't work");
    } finally {
      setBusy(false);
    }
  };
  const fileTicket = async () => {
    if (!c.draftTicket) return;
    try {
      const t = await c.draftTicket(ticked[0]?.label ?? "Design changes", notes.trim());
      setTicket(`Filed #${t.number}`);
    } catch (e) {
      setTicket(e instanceof Error && e.message ? e.message : "The ticket wasn't filed");
    }
  };
  // RN-12: the ticked steps' on-system score, summed (the check pass's result lives on the session's steps).
  const checkOf = new Map(sessionSteps.map((s) => [s.n, s.check]));
  const score = handoffScore(
    ticked.map((s) => checkOf.get(s.n)),
    !!info.draft,
  );
  const verb = info.draft ? "Download zip" : ship ? "Open pull request" : "Send to dev";
  const n = ticked.length;
  return (
    <Sheet
      size="md"
      title={ship && !info.draft ? "Open pull request" : "Send to dev"}
      subtitle={`${n} of ${info.steps.length} ${info.steps.length === 1 ? "change" : "changes"} will go`}
      onClose={onClose}
      closing={closing}
      testId="sheet-send"
      footer={
        result ? (
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            {c.draftTicket && n > 0 && (
              <button type="button" className="ip-kit-btn ip-kit-btn--ghost" onClick={() => void fileTicket()} data-testid="handoff-ticket">
                Write a ticket
              </button>
            )}
            {canPush && (
              <button
                type="button"
                className="ip-kit-btn"
                aria-disabled={!!busy || n === 0 || undefined}
                onClick={() => void send("push")}
                data-testid="handoff-push"
                title="Push the branch without opening a pull request"
              >
                {busy === "push" ? "Pushing…" : "Push"}
              </button>
            )}
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--primary"
              aria-disabled={!!busy || n === 0 || undefined}
              onClick={() => void send()}
              data-testid="handoff-send"
            >
              {busy && busy !== "push" ? "Sending…" : verb}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="ed-col v-sd-form" data-testid="handoff-result" role="status">
          <b>{result.text}</b>
          {result.url && (
            <a href={result.url} target="_blank" rel="noreferrer">
              {result.urlLabel ?? result.url}
            </a>
          )}
          {result.manual && <pre className="ed-log">{result.manual}</pre>}
        </div>
      ) : (
        <div className="ed-col v-sd-form">
          {info.pr && <PrCard pr={info.pr} ship={ship} />}
          <label className="ed-col">
            <b>Summary</b>
            <textarea
              className="ip-kit-input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="What should the engineer know?"
              data-testid="handoff-notes"
            />
          </label>
          <div className="ed-col">
            <b>Changes</b>
            <ul className="ed-col" aria-label="Changes">
              {info.steps.map((s) => (
                <li key={s.n}>
                  <label className="ed-li ed-li--static">
                    <input type="checkbox" checked={!off.has(s.n)} onChange={() => toggle(s.n)} data-testid="handoff-step" />
                    <span>{s.label}</span>
                  </label>
                  {s.files.length > 0 && ship && <span className="ed-quiet ed-mono">{s.files.join(", ")}</span>}
                </li>
              ))}
            </ul>
            {files.length > 0 && (
              <span className="ed-quiet" data-testid="handoff-files">
                {files.length === 1 ? "1 file changes" : `${files.length} files change`}
                {ship ? `: ${files.join(", ")}` : ""}
              </span>
            )}
            {score && (
              <span className="ed-row" data-testid="handoff-onsystem">
                <span className={`v-score${score.chip.miss ? " v-score--miss" : ""}`} data-testid="handoff-score" title={score.chip.title}>
                  {score.chip.text}
                </span>
                <span className="ed-quiet">{score.line}</span>
              </span>
            )}
          </div>
          {info.shots && (info.shots.before || info.shots.after) && (
            <div className="ed-row" data-testid="handoff-shots">
              {info.shots.before && <img src={info.shots.before} alt="Before" style={{ maxWidth: "48%", borderRadius: "var(--r-3)" }} />}
              {info.shots.after && <img src={info.shots.after} alt="After" style={{ maxWidth: "48%", borderRadius: "var(--r-3)" }} />}
            </div>
          )}
          {check && check !== "loading" && check.explored?.length ? <Explored picks={check.explored} /> : null}
          {check && (
            <div className="ed-col" data-testid="handoff-check">
              <b>Design check</b>
              {check === "loading" ? (
                <span className="ed-quiet">Checking…</span>
              ) : check.error ? (
                <span className="ed-quiet">{check.error}</span>
              ) : check.lines.length === 0 ? (
                <span className="ed-quiet">No off-system values</span>
              ) : (
                check.lines.map((l, i) => (
                  <span key={i} className="ed-quiet">
                    {l}
                  </span>
                ))
              )}
              <span className="ed-quiet">The check never blocks sending.</span>
            </div>
          )}
          {ticket && (
            <span className="ed-quiet" role="status">
              {ticket}
            </span>
          )}
          {error && (
            <p className="ip-tile-error" role="alert" data-testid="handoff-error">
              {error}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

function PrCard({ pr, ship }: { pr: NonNullable<HandoffInfo["pr"]>; ship: boolean }) {
  return (
    <div className="ed-col" role="group" aria-label={ship ? "Pull request" : "Sent"} data-testid="handoff-pr">
      <b>{pr.label}</b>
      {pr.url ? (
        <a href={pr.url} target="_blank" rel="noreferrer">
          {ship ? `PR #${pr.number ?? ""}` : "See what the engineers see"}
        </a>
      ) : null}
      {ship && pr.branch ? <span className="ed-quiet ed-mono">{pr.branch}</span> : null}
      {pr.checks ? (
        <span className="ed-quiet">{pr.checks === "passing" ? "Checks passing" : pr.checks === "failing" ? "Checks failing" : "Checks running"}</span>
      ) : null}
      {pr.changesSince ? <span className="ed-quiet">{pr.changesSince} new changes since it was sent</span> : null}
    </div>
  );
}

/** DX-15: each explore pick the ticked changes make real, in the words the PR body's Explored section uses. */
function Explored({ picks }: { picks: HandoffExplored[] }) {
  return (
    <div className="ed-col" data-testid="handoff-explored" role="group" aria-label="Explored">
      <b>Explored</b>
      {picks.map((p) => (
        <div key={p.name} style={{ display: "flex", flexDirection: "column", gap: 2 }} data-testid="handoff-explored-pick">
          {picks.length > 1 && <span>{p.name}</span>}
          <span className="ed-quiet">
            {p.takes.length === 1 ? "1 take" : `${p.takes.length} takes`} explored; {p.picked} was picked{p.by ? ` by ${p.by}` : ""} and made real.
          </span>
          {p.criteria.length > 0 && <span className="ed-quiet">Criteria: {p.criteria.join(", ")}</span>}
          <span className="ed-quiet">
            Picked {p.picked}: {p.why ?? "no reason given"}
          </span>
          {p.notPicked.map((n) => (
            <span key={n.option} className="ed-quiet">
              {n.option} not picked: {n.reasons.length ? n.reasons.join("; ") : "no reason given"}
            </span>
          ))}
          {p.metric && <span className="ed-quiet">Metric: {p.metric}</span>}
        </div>
      ))}
    </div>
  );
}
