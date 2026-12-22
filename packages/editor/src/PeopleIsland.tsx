/**
 * The top-right bar: the zoom (its menu has fit, 100% and the map), Compare, your agents, and the one primary button: Create PR
 * with how many changes are ready, or Make it real on a draft. Create PR stays in the Tab order when it can't act, and
 * its tooltip says why. Its count rolls and its fill crossfades to ink with one soft pulse when it becomes ready.
 */
import { useEffect, useRef, useState } from "react";
import { tip } from "./surfaces/tips.js";
import { canHandOff, openHandoff } from "./keys.js";
import { makeItReal } from "./drafts/makeItReal.js";
import { shareIslandModel } from "./islands.js";
import { RollingCount } from "./ProjectIsland.js";
import { useCommands, useSession, useSessionApi, useView, useViewApi } from "./stores.js";

export function PeopleIsland() {
  const hidden = useView((s) => s.chromeHidden);
  const draft = useView((s) => s.depth === "draft");
  return (
    <div
      className="e-isl e-tr ed-isl ed-isl--top"
      role="group"
      aria-label="View and send"
      data-testid="people-island"
      data-state={hidden ? "closed" : "open"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
    >
      <ZoomButton />
      <span className="ed-div" aria-hidden="true" />
      <CompareButton />
      <AgentsButton />
      {draft ? <MakeReal /> : <SendToDev />}
    </div>
  );
}

/** How long the zoom figure must hold still before it is announced (it changes on every camera frame). */
const ANNOUNCE_MS = 400;

/**
 * The zoom % (V3-05 › Share island): mono 12, tabular figures, updated on every camera frame (MO-ISL-14); it opens the
 * zoom menu (Navigator.tsx). The new value is announced politely once the camera settles.
 */
function ZoomButton() {
  const view = useViewApi();
  const pct = useView((s) => Math.round(s.camera.zoom * 100));
  const open = useView((s) => s.popover === "zoom");
  const [spoken, setSpoken] = useState(pct);
  useEffect(() => {
    const t = setTimeout(() => setSpoken(pct), ANNOUNCE_MS);
    return () => clearTimeout(t);
  }, [pct]);
  return (
    <>
      <button
        type="button"
        className="ed-tb ed-press ed-zoom"
        aria-label={`Zoom ${pct}%, open zoom menu`}
        aria-haspopup="menu"
        aria-expanded={open}
        {...tip("Zoom")}
        data-testid="editor-zoom-pct"
        onClick={() => view.getState().toggle("zoom")}
      >
        {pct}%
      </button>
      <span className="ed-sr" aria-live="polite" data-testid="editor-zoom-said">
        Zoom {spoken}%
      </span>
    </>
  );
}

/** Compare, once there is a design to hold against the original app. */
function CompareButton() {
  const view = useViewApi();
  const some = useSession((s) => !!s.designs?.designs.length);
  if (!some) return null;
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-agents"
      aria-label="Compare"
      {...tip("Compare")}
      data-testid="editor-compare"
      onClick={() => view.getState().openSheet("compare")}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="M8 3v10" />
      </svg>
    </button>
  );
}

function AgentsButton() {
  const view = useViewApi();
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-agents"
      aria-label="Your agents"
      {...tip("Your agents")}
      data-testid="editor-agents"
      onClick={() => view.getState().openSheet("settings", "agents")}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.5 2v3M10.5 2v3M4 5h8v3a4 4 0 0 1-8 0zM8 12v2.5" />
      </svg>
    </button>
  );
}

export { makeItReal };

/** Decisions › Words: in a draft file the primary button links the draft to a repo, never the hand-off. */
function MakeReal() {
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-handoff"
      data-on=""
      {...tip("Make it real: link this draft to a repo")}
      data-testid="editor-make-real"
      onClick={(e) => makeItReal(e.currentTarget)}
    >
      Make it real
    </button>
  );
}

/**
 * Send to dev (SH-17, V3-05): ink, with the count in mono, when there is something to send; the fill and muted, with
 * the reason in its tooltip, when not (aria-disabled, never `disabled`, so it stays in the Tab order and says why).
 * MO-ISL-7: when it becomes ready the fill crossfades to ink and it pulses once on soft; going back has no pulse.
 */
function SendToDev() {
  const ready = useSession((s) => s.handoff.ready);
  const available = useSession((s) => s.handoff.available);
  const behaviour = useSession((s) => !!s.handoff.behaviour);
  const commands = useCommands();
  const session = useSessionApi();
  const view = useViewApi();
  const model = shareIslandModel({ file: "repo", ready }).send;
  const on = "enabled" in model && model.enabled;
  const can = on && (!!commands.handOff || !!commands.loadHandoff) && available;
  const word = "Create PR";
  const why =
    "reason" in model
      ? model.reason
      : !commands.handOff && !commands.loadHandoff
        ? "This project can't create a pull request"
        : !available
          ? "A pull request can't start here yet"
          : null;
  const count = ready === 1 ? "1 change" : `${ready} changes`;
  const pulse = usePulse(can);
  const first = useRef(ready);
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-handoff"
      data-on={can ? "" : undefined}
      data-pulse={pulse ? "" : undefined}
      data-count={ready > 0 ? ready : undefined}
      aria-disabled={can ? "false" : "true"}
      aria-label={ready > 0 ? `${word}, ${count} ready${behaviour ? ", one changes behaviour" : ""}` : word}
      aria-description={why ?? undefined}
      {...tip(why ?? `${word}: ${count}`, "⌘⇧↵")}
      data-testid="editor-handoff"
      onClick={() => {
        if (canHandOff(session, commands)) openHandoff(view, commands);
      }}
    >
      {word}
      {ready > 0 ? <RollingCount value={ready} testId="editor-handoff-count" className="ed-mono ed-handoff-n" arrived={first.current !== ready} /> : null}
      {behaviour && ready > 0 ? <span className="ed-amber" aria-hidden="true" data-testid="editor-handoff-behaviour" /> : null}
    </button>
  );
}

/** True for one soft spring's time after `on` turns true (never on mount, never when it turns false). */
function usePulse(on: boolean): boolean {
  const was = useRef(on);
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    const rose = on && !was.current;
    was.current = on;
    if (!rose) return setPulse(false);
    setPulse(true);
    const t = setTimeout(() => setPulse(false), 600);
    return () => clearTimeout(t);
  }, [on]);
  return pulse;
}
