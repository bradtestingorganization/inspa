/**
 * The project island (master doc › E07 Islands, SH-7): 12 px from the top-left, 40 px tall, 4 px inset, 32 px
 * buttons. What you're in: the mark (SH-8, the inspa menu; it winds while an agent works), the project's name (SH-9,
 * its popover), the app status (SH-10), a divider, the session chip (SH-11, Pro only) and History (SH-12).
 *
 * It never moves when panels open. ⌘\ hides it with the rest of the chrome (the kit's `[data-hidden]` pose). Hover and
 * press change colour in the same frame; nothing here animates but the mark and the step count's crossfade.
 */
import { useEffect, useRef, useState } from "react";
import { Branch, Chevron, Clock, External } from "./icons.js";
import { Mark } from "./Mark.js";
import { appStatus, stepsLabel } from "./session.js";
import { useSession, useView, useViewApi } from "./stores.js";
import type { Popover } from "./view.js";
import { tip } from "./surfaces/tips.js";

/** The app status chip's clock: "Starting · 4 s" counts, and Reloading shows once a reload passes 400 ms. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function usePopoverButton(p: Popover) {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  return { "aria-expanded": popover === p, onClick: () => view.getState().toggle(p) };
}

export function ProjectIsland() {
  const project = useSession((s) => s.project);
  const client = useSession((s) => s.client?.name ?? null);
  const working = useSession((s) => s.agent === "working");
  const hidden = useView((s) => s.chromeHidden);
  const simple = useView((s) => s.depth === "simple");
  const menu = usePopoverButton("menu");
  const name = usePopoverButton("project");
  return (
    <div className="e-isl e-tl ed-isl" role="group" aria-label="Project" data-testid="project-island" data-hidden={hidden ? "" : undefined} inert={hidden}>
      <button
        type="button"
        className="ed-tb ed-press ed-mark-btn"
        aria-label={working ? "inspa menu: an agent is working" : "inspa menu"}
        {...tip("inspa menu")}
        aria-haspopup="menu"
        data-testid="editor-mark"
        {...menu}
      >
        <Mark working={working} />
      </button>
      <button
        type="button"
        className="ed-tb ed-press ed-name"
        aria-haspopup="dialog"
        {...tip(client ? `${client} · ${project ?? "This project"}` : (project ?? "This project"))}
        data-testid="editor-project"
        {...name}
      >
        {client ? (
          <>
            <span className="ed-client" data-testid="editor-client">
              {client}
            </span>
            <span className="ed-quiet" aria-hidden="true">
              ·
            </span>
          </>
        ) : null}
        <b>{project ?? "This project"}</b>
        <Chevron />
      </button>
      <AppStatus />
      <span className="ed-div" aria-hidden="true" />
      {!simple && <SessionChip />}
      <HistoryButton simple={simple} />
    </div>
  );
}

function AppStatus() {
  const app = useSession((s) => s.app);
  const depth = useView((s) => s.depth);
  const ticking = app.state === "starting" || app.state === "reloading";
  const now = useNow(ticking);
  const status = appStatus(app, depth, now);
  const pop = usePopoverButton("status");
  return (
    <button
      type="button"
      className="ed-press ed-status"
      data-tone={status.tone}
      data-state={status.state}
      aria-haspopup="dialog"
      aria-label={`App: ${status.label}`}
      {...tip(status.hint ?? "The dev server's log")}
      data-testid="editor-app-state"
      {...pop}
    >
      {status.state === "preview" ? <External /> : <span className="ed-dot" aria-hidden="true" />}
      <span role="status">{status.label}</span>
    </button>
  );
}

function SessionChip() {
  const session = useSession((s) => s.session);
  const behind = useSession((s) => s.branch.behind);
  const conflict = useSession((s) => s.branch.conflict);
  const orig = useView((s) => (s.shipCode ? "main" : "the original"));
  const pop = usePopoverButton("session");
  const name = session ?? "No session";
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-session"
      aria-haspopup="dialog"
      aria-label={`Session ${name}${behind ? `, ${behind} behind ${orig}` : ""}${conflict ? ", conflicts with ${orig}" : ""}`}
      {...tip(conflict ? `This session conflicts with ${orig}` : `Session ${name}`)}
      data-conflict={conflict ? "" : undefined}
      data-testid="editor-session"
      {...pop}
    >
      <Branch />
      <span className="ed-mono">{name}</span>
      {behind > 0 && (
        <span className="ed-behind" data-testid="editor-session-behind">
          {behind} behind
        </span>
      )}
    </button>
  );
}

/**
 * Clock and step count (SH-12); Simple shows the clock only. The count crossfades when a step lands, and a blue dot
 * stays until History is opened after a new step (C11). It opens History and changes on the latest entry.
 */
function HistoryButton({ simple }: { simple: boolean }) {
  const cur = useSession((s) => s.cur);
  const seenAt = useView((s) => s.historySeenAt);
  const open = useView((s) => s.sheet === "history");
  const fresh = useSession((s) => s.steps.some((x) => x.at !== undefined && x.at > seenAt));
  const view = useViewApi();
  const first = useRef(cur);
  const ticked = first.current !== cur;
  const dot = fresh && !open;
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-steps"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`History, ${stepsLabel(cur).toLowerCase()}${dot ? ", a new step landed" : ""}`}
      {...tip("History", "⇧H")}
      data-testid="editor-steps"
      data-new={dot ? "" : undefined}
      onClick={() => view.getState().toggleHistory()}
    >
      <Clock />
      {!simple && (
        <span key={cur} className="ed-mono ed-count" data-tick={ticked ? "" : undefined} data-testid="editor-steps-count">
          {Math.max(0, cur)}
        </span>
      )}
    </button>
  );
}
