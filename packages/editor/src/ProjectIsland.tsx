/**
 * The top-left bar: with one page open alone, Back; the mark (the inspa menu; its ring winds in the spark colours while any run works), Home (Back takes its place), the
 * project (its menu), and the design you are on (or "Original app"), which opens the designs. The
 * app's status shows only when it isn't simply running, and a draft says Draft.
 */
import { liquid } from "@inspa/kit/motion";
import { keyText } from "./keyText.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { originalName } from "./designs/model.js";
import { BackToPages, PageCrumb } from "./frames/OpenPage.js";
import { Chevron, External, HomeGrid } from "./icons.js";
import { statusKind } from "./islands.js";
import { Mark } from "./Mark.js";
import { isLive, type RunsStore } from "./runs/store.js";
import { appStatus } from "./session.js";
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
  const working = useWorking(runs);
  const ring = useRef<HTMLSpanElement>(null);
  const winding = useWinding(working, ring);
  const hidden = useView((s) => s.chromeHidden);
  const draft = useView((s) => s.depth === "draft");
  const running = useSession((s) => s.app.state === "running");
  const alone = useView((s) => s.focusedFrame !== null);
  const view = useViewApi();
  const root = useRef<HTMLDivElement>(null);
  // Where this bar ends, so what sits beside it (Your edits) keeps clear.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => el.closest<HTMLElement>(".ed")?.style.setProperty("--ed-proj", `${el.offsetLeft + el.offsetWidth}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const menu = usePopoverButton("menu");
  const name = usePopoverButton("project-menu");
  return (
    <div
      ref={root}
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
      {alone && (
        <>
          <BackToPages />
          <span className="ed-div" aria-hidden="true" />
        </>
      )}
      <button
        type="button"
        className="ed-tb ed-press ed-mark-btn"
        aria-label={winding ? "Inspa menu, an agent is working" : "Inspa menu"}
        {...tip("Inspa menu")}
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
      {!alone && (
        <button
          type="button"
          className="ed-tb ed-press ed-home"
          {...tip("Home", "⌘⇧H")}
          data-testid="editor-home"
          onClick={() => view.getState().openSheet("home")}
        >
          <HomeGrid />
          Home
        </button>
      )}
      <span className="ed-div" aria-hidden="true" />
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
        <span className="ed-pname">{project ?? "This project"}</span>
      </button>
      {draft ? (
        <span className="ed-draft-chip" data-testid="editor-draft-chip">
          Draft
        </span>
      ) : (
        <>
          <span className="ed-quiet" aria-hidden="true">
            /
          </span>
          <DesignCrumb />
          <PageCrumb />
          {running ? null : <AppStatus />}
        </>
      )}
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

/** The design you are on, or "Original app". It opens the designs. */
function DesignCrumb() {
  const name = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name ?? (s.designs && originalName(s.designs)));
  const button = usePopoverButton("designs");
  // Until the daemon says which design is open, it names none.
  if (!name) return null;
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-session"
      aria-haspopup="dialog"
      {...tip("The design you're on")}
      data-testid="editor-session"
      {...button}
    >
      <b>{name}</b>
      <Chevron />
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
      <kbd className="ed-kbd">{keyText("⌘\\")}</kbd>
      <span>to bring it back</span>
    </div>
  );
}
