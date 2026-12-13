/**
 * The project island (master doc › Canvas screens › V3-05 Islands, which replaces E07 SH-7 to SH-12): top-left, 12 px
 * from the window's edges, 44 px tall, 6 px inset, 32 px buttons. Who and where: the mark (the inspa menu; its ring
 * winds in the spark colours while any run works), the project's name (the project menu), the app status (a repo file
 * only: Running, Starting, or App stopped, a button that shows why), the Draft chip (a draft file), a divider, the
 * branch chip (a repo file with "I ship code" on) and History (its count hides at zero).
 *
 * Motion (V3-05 › Motion, recipes from V3-01): it arrives on soft when the editor opens (MO-ISL-1); ⌘\ hides it on
 * the 120 ms fade and brings it back on glide (MO-ISL-2, 3, CSS in editor.css); the ring crossfades in and winds
 * (MO-ISL-4) and stops at the end of its turn, never mid-turn; the app status chip FLIP-morphs to its new width on
 * snap with its label crossfading (MO-ISL-5); History's count rolls (MO-ISL-6); buttons sink on press (MO-ISL-8).
 */
import { liquid } from "@inspa/kit/motion";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Branch, Chevron, Clock, External } from "./icons.js";
import { projectIslandModel, statusKind } from "./islands.js";
import { Mark } from "./Mark.js";
import { isLive, type RunsStore } from "./runs/store.js";
import { appStatus } from "./session.js";
import { entriesOf, turnsLabel } from "./history/turns.js";
import { usePresence } from "./sheets/Sheet.js";
import { useSession, useView, useViewApi } from "./stores.js";
import type { Popover } from "./view.js";
import { tip } from "./surfaces/tips.js";
import { useLiquid } from "./useLiquid.js";

function usePopoverButton(p: Popover) {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  return { "aria-expanded": popover === p, onClick: () => view.getState().toggle(p) };
}

const NO_RUNS: RunsStore = { getState: () => ({ runs: [] }), subscribe: () => () => {} } as unknown as RunsStore;

/** Any run working: the host's agent signal, or a live run in the runs feed. */
function useWorking(runs: RunsStore | undefined): boolean {
  const agent = useSession((s) => s.agent === "working");
  const live = useStore(runs ?? NO_RUNS, (s) => s.runs.some(isLive));
  return agent || live;
}

/** Whether the motion is reduced right now. */
function reduced(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * MO-ISL-4: winds while working; when the work ends it finishes the turn it is in (its next `animationiteration`),
 * then fades. A new run before then keeps it going, so the rotation never jumps. Reduced motion: it stops at once.
 */
function useWinding(working: boolean, ring: React.RefObject<HTMLElement | null>): boolean {
  const [winding, setWinding] = useState(working);
  useEffect(() => {
    if (working) return setWinding(true);
    if (!winding) return;
    const el = ring.current;
    if (!el || reduced()) return setWinding(false);
    const stop = () => setWinding(false);
    el.addEventListener("animationiteration", stop, { once: true });
    // A turn is 2.4 s: never longer than that, even if the iteration event never comes (a hidden tab).
    const t = setTimeout(stop, 2500);
    return () => {
      el.removeEventListener("animationiteration", stop);
      clearTimeout(t);
    };
  }, [working, winding, ring]);
  return winding;
}

export function ProjectIsland({ runs }: { runs?: RunsStore }) {
  const project = useSession((s) => s.project);
  const client = useSession((s) => s.client?.name ?? null);
  const cur = useSession((s) => s.cur);
  const steps = useSession((s) => s.steps);
  const you = useSession((s) => s.you?.name ?? null);
  // V3-10 The way in: the button counts turns (a run's steps are one turn), as History's header does; undone ones don't count.
  const turns = useMemo(() => entriesOf(steps, cur, you).filter((e) => !e.undone).length, [steps, cur, you]);
  const working = useWorking(runs);
  const ring = useRef<HTMLSpanElement>(null);
  const winding = useWinding(working, ring);
  const hidden = useView((s) => s.chromeHidden);
  const draft = useView((s) => s.depth === "draft");
  const shipCode = useView((s) => s.shipCode);
  const model = projectIslandModel({ file: draft ? "draft" : "repo", shipCode, history: turns });
  const menu = usePopoverButton("menu");
  const name = usePopoverButton("project-menu");
  return (
    <div
      className="e-isl e-tl ed-isl ed-isl--top"
      // V3-04 › Regions: the first F6 region; the people island beside it is reached from it by Tab.
      role="banner"
      aria-label="Project"
      data-region="banner"
      data-testid="project-island"
      data-state={hidden ? "closed" : "open"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
    >
      <button
        type="button"
        className="ed-tb ed-press ed-mark-btn"
        aria-label={winding ? "inspa menu, an agent is working" : "inspa menu"}
        {...tip("inspa menu")}
        aria-haspopup="menu"
        data-testid="editor-mark"
        data-working={winding ? "" : undefined}
        {...menu}
      >
        <span ref={ring} className="ed-mark-ring" aria-hidden="true">
          <i />
        </span>
        <Mark working={winding} />
      </button>
      <button
        type="button"
        className="ed-tb ed-press ed-name"
        aria-haspopup="menu"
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
      {model.appStatus ? <AppStatus /> : null}
      {model.draftChip ? (
        <span className="ed-draft-chip" data-testid="editor-draft-chip">
          Draft
        </span>
      ) : null}
      <span className="ed-div" aria-hidden="true" />
      {model.branch ? <SessionChip /> : null}
      <HistoryButton count={model.history.count} showCount={model.history.showCount} />
    </div>
  );
}

/** The chip's accessible name: what it says, as a sentence (V3-05 › Keys and accessibility › Status). */
const SPOKEN = { running: "App running", starting: "App starting", stopped: "App stopped, show why", disconnected: "Disconnected: inspa stopped" } as const;

/**
 * SH-10 / V3-05: the app status chip. Running (--ok-soft, a live dot), Starting (--warn-soft, a turning quarter
 * ring), App stopped (--danger-soft): a button that opens the dev server's log and what to do. MO-ISL-5: on a new
 * status the pill FLIP-morphs to its new width on snap (liquid.morph, its label counter-scaled so it never stretches)
 * and the new label rises in.
 */
function AppStatus() {
  const app = useSession((s) => s.app);
  const depth = useView((s) => s.depth);
  const status = appStatus(app, depth);
  const kind = statusKind(app.state);
  const pop = usePopoverButton("status");
  const ref = useRef<HTMLButtonElement>(null);
  const last = useRef<{ label: string; rect: { left: number; top: number; width: number; height: number } } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const saved = el.style.transform;
    el.style.transform = "";
    const r = el.getBoundingClientRect();
    el.style.transform = saved;
    const prev = last.current;
    last.current = { label: status.label, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
    if (prev && prev.label !== status.label && Math.abs(prev.rect.width - r.width) > 0.5) void liquid.morph(el, prev.rect, { spring: "snap", radius: 12 });
  }, [status.label]);
  return (
    <button
      ref={ref}
      type="button"
      className="ed-press ed-status"
      data-tone={status.tone}
      data-state={status.state}
      data-status={kind}
      aria-haspopup="dialog"
      aria-label={kind === "running" && status.state !== "running" ? `App: ${status.label}` : SPOKEN[kind]}
      {...tip(status.hint ?? (kind === "stopped" ? "Show why: the dev server's log" : "The dev server's log"))}
      data-testid="editor-app-state"
      {...pop}
    >
      <span className="ed-status-c" data-counter="">
        {status.state === "preview" ? <External /> : <span className="ed-dot" aria-hidden="true" />}
        <span key={status.label} className="ed-status-l" role="status">
          {status.label}
        </span>
      </span>
    </button>
  );
}

function SessionChip() {
  const session = useSession((s) => s.session);
  const branch = useSession((s) => s.branch.name);
  const behind = useSession((s) => s.branch.behind);
  const conflict = useSession((s) => s.branch.conflict);
  const pop = usePopoverButton("session");
  // V3-05 › 11: the chip reads the git branch ("invoices-polish"); the session's name only until the daemon says.
  const name = branch || session || "No branch";
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-session"
      aria-haspopup="dialog"
      aria-label={`Branch ${name}${behind ? `, ${behind} behind main` : ""}${conflict ? ", conflicts with main" : ""}`}
      {...tip(conflict ? "This branch conflicts with main" : `Branch ${name}`)}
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
 * MO-ISL-6: a count that rolls. The old number moves up 8 px and fades on the exit fade; the new one comes up from
 * 8 px on snap. Only the new one carries `testId` (and data-tick once it has changed); reduced motion crossfades.
 */
export function RollingCount({ value, testId, className = "", arrived = false }: { value: number; testId: string; className?: string; arrived?: boolean }) {
  const [prev, setPrev] = useState<{ value: number; key: number } | null>(null);
  const shown = useRef(value);
  // `arrived`: it mounts because the number just appeared (History's first change, the first change ready): that rolls in too.
  const ticks = useRef(arrived ? 1 : 0);
  useLayoutEffect(() => {
    if (shown.current === value) return;
    setPrev({ value: shown.current, key: ticks.current });
    shown.current = value;
    ticks.current += 1;
    const t = setTimeout(() => setPrev(null), 160);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <span className={`ed-roll ${className}`}>
      {prev ? (
        <span key={`out-${prev.key}`} className="ed-roll-out" aria-hidden="true">
          {prev.value}
        </span>
      ) : null}
      <span key={`in-${ticks.current}`} className="ed-roll-in" data-tick={ticks.current > 0 ? "" : undefined} data-testid={testId}>
        {value}
      </span>
    </span>
  );
}

/**
 * History (SH-12, V3-05): the clock, and the count in mono once there is one (zero shows the clock only, never "0").
 * A blue dot stays until History is opened after a new step (C11). It opens History on the latest change.
 */
function HistoryButton({ count, showCount }: { count: number; showCount: boolean }) {
  const seenAt = useView((s) => s.historySeenAt);
  const open = useView((s) => s.sheet === "history");
  const fresh = useSession((s) => s.steps.some((x) => x.at !== undefined && x.at > seenAt));
  const view = useViewApi();
  const dot = fresh && !open;
  // The count as the island first showed it: a later first count rolls in (MO-ISL-6) rather than blinking on.
  const first = useRef(count);
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-steps"
      aria-haspopup="dialog"
      aria-expanded={open}
      // V3-10 Anatomy › The way in: "History, 12 turns ⇧H" in the aria and the tooltip.
      aria-label={`History, ${turnsLabel(count)}${dot ? ", a new step landed" : ""}`}
      aria-keyshortcuts="Shift+H"
      {...tip(count > 0 ? `History, ${turnsLabel(count)}` : "History", "⇧H")}
      data-testid="editor-steps"
      data-new={dot ? "" : undefined}
      onClick={() => view.getState().toggleHistory()}
    >
      <Clock />
      {showCount ? <RollingCount value={count} testId="editor-steps-count" className="ed-mono ed-count" arrived={first.current !== count} /> : null}
    </button>
  );
}

/** How long the ⌘\ hint stays (V3-05 state 12: "gone after 2 s"). */
export const CHROME_HINT_MS = 2000;

/**
 * V3-05 state 12: hiding the chrome (⌘\) says how to get it back: a small hint at the bottom that arrives on soft
 * after the islands have left, and leaves on the fade after 2 s (or as soon as the chrome is back).
 */
export function ChromeHint() {
  const hidden = useView((s) => s.chromeHidden);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!hidden) return setOn(false);
    setOn(true);
    const t = setTimeout(() => setOn(false), CHROME_HINT_MS);
    return () => clearTimeout(t);
  }, [hidden]);
  const { shown, closing } = usePresence(on ? true : null);
  if (!shown) return null;
  return <Hint closing={closing} />;
}

function Hint({ closing }: { closing: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLiquid(ref, closing, { spring: "soft", origin: "50% 100%" });
  return (
    <div ref={ref} className="ed-chrome-hint" role="status" data-testid="chrome-hint">
      <b>Chrome hidden</b>
      <kbd className="ed-kbd">⌘\</kbd>
      <span>to bring it back</span>
    </div>
  );
}
