/**
 * The top-right bar: light or dark for the app, the zoom (its menu has fit, 100% and the map), Compare, Share, and the one primary button: Export
 * with how many changes are ready, or Make it real on a draft.
 */
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { loadShare, shareStore } from "./share/store.js";
import { tip } from "./surfaces/tips.js";
import { makeItReal } from "./drafts/makeItReal.js";
import { RollingCount } from "./ProjectIsland.js";
import { useCanvasTheme, useFrameCommands, useHasThemes } from "./frames/facts.js";
import { useCommands, useSession, useView, useViewApi } from "./stores.js";
import { inLibrary } from "./system/libraryView.js";

export function PeopleIsland() {
  const hidden = useView((s) => s.chromeHidden);
  const draft = useView((s) => s.depth === "draft");
  const library = useView(inLibrary);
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
      {!library && (
        <>
          <ThemeButton />
          <ZoomButton />
          <span className="ed-div" aria-hidden="true" />
        </>
      )}
      <CompareButton />
      {draft ? null : <ShareButton />}
      {draft ? <MakeReal /> : <ExportButton />}
    </div>
  );
}

/** How often the bar looks for new comments on the links. */
const LOOK_MS = 60_000;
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

/** Light or dark, for every page of the person's app at once: how they look at it, as the zoom is. Only for an app that has both. */
function ThemeButton() {
  const { setAppTheme } = useFrameCommands();
  const both = useHasThemes();
  const opened = useView((s) => s.focusedFrame ?? s.selected);
  const now = useCanvasTheme(opened);
  if (!both || !setAppTheme) return null;
  const other = now === "dark" ? "light" : "dark";
  const label = `Show your app in ${other}`;
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-tb-icon"
      aria-label={label}
      {...tip(label)}
      data-testid="editor-app-theme"
      data-theme-shown={now}
      onClick={() => setAppTheme(other)}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {now === "dark" ? (
          <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8z" />
        ) : (
          <>
            <circle cx="8" cy="8" r="2.75" />
            <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
          </>
        )}
      </svg>
    </button>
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
      className="ed-tb ed-press ed-tb-icon"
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

/** Share: a link to the design, with a dot while someone's comment on one waits. */
function ShareButton() {
  const { share } = useCommands();
  const view = useViewApi();
  const open = useView((s) => s.popover === "share");
  const waiting = useStore(shareStore, (s) => s.state?.links.reduce((n, l) => n + l.openComments, 0) ?? 0);
  useEffect(() => {
    if (!share) return;
    const look = () => void (document.hidden || loadShare(share));
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [share]);
  if (!share) return null;
  const label = waiting ? `Share, ${waiting === 1 ? "1 comment" : `${waiting} comments`} to read` : "Share";
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-share"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      {...tip(label)}
      data-testid="editor-share"
      onClick={() => view.getState().toggle("share")}
    >
      Share
      {waiting ? <span className="ed-share-dot" aria-hidden="true" /> : null}
    </button>
  );
}

/**
 * Export: every way to take the work out, with how many changes there are. It always opens, as a picture and the code
 * need no change. It pulses once when the first change is ready.
 */
function ExportButton() {
  const ready = useSession((s) => s.handoff.ready);
  const behaviour = useSession((s) => !!s.handoff.behaviour) && ready > 0;
  const open = useView((s) => s.popover === "export");
  const view = useViewApi();
  const count = ready === 1 ? "1 change" : `${ready} changes`;
  const pulse = usePulse(ready > 0);
  const first = useRef(ready);
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-handoff"
      data-on=""
      data-pulse={pulse ? "" : undefined}
      data-count={ready > 0 ? ready : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={ready > 0 ? `Export, ${count}${behaviour ? ", one changes behaviour" : ""}` : "Export"}
      {...tip(ready > 0 ? `Export: ${count}` : "Export")}
      data-testid="editor-handoff"
      onClick={() => view.getState().toggle("export")}
    >
      Export
      {ready > 0 ? <RollingCount value={ready} testId="editor-handoff-count" className="ed-mono ed-handoff-n" arrived={first.current !== ready} /> : null}
      {behaviour ? <span className="ed-amber" aria-hidden="true" data-testid="editor-handoff-behaviour" /> : null}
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
