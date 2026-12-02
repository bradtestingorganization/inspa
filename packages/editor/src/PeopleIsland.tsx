/**
 * The share island (master doc › Canvas screens › V3-05 Islands, which replaces E07 SH-13 to SH-17): top-right, 12 px
 * from the window's edges, the same 44 px island as the project's. How you look at it and who it goes to: the zoom %
 * (it opens the zoom menu: zoom in and out, 100%, fit, the minimap; the bottom-right navigator is gone), a divider,
 * presence (SH-14, only when someone else is here), Export ▾ on an HTML/CSS project (C07), Share (SH-16) and the one
 * primary button: Send to dev in a repo file (ink with its count when something is ready; muted, saying why, when not)
 * or Make it real in a draft file (Decisions › Words). There is no depth switch: depth follows the file (SY-3).
 *
 * Controls that can't act yet stay in the Tab order with `aria-disabled` and a tooltip that says why.
 * Motion: the zoom figure updates every frame in tabular figures (MO-ISL-14, no roll); Send to dev's count rolls
 * (MO-ISL-6) and, when it becomes ready, its fill crossfades to ink with one soft pulse (MO-ISL-7).
 */
import { useEffect, useRef, useState } from "react";
import { useSizeClass } from "./windowSize.js";
import { ExportButton } from "./export/ExportMenu.js";
import { tip } from "./surfaces/tips.js";
import { canHandOff, openHandoff } from "./keys.js";
import { makeItReal } from "./drafts/makeItReal.js";
import { shareIslandModel } from "./islands.js";
import { RollingCount } from "./ProjectIsland.js";
import { initials, isIdle, personColor, personLine, type Person } from "./session.js";
import { useAgentMembers } from "./people/guests.js";
import { AvatarSlot } from "./cloud/SlotHosts.js";
import { useCommands, useFileDepth, useSession, useSessionApi, useView, useViewApi } from "./stores.js";

export function PeopleIsland() {
  const hidden = useView((s) => s.chromeHidden);
  const draft = useView((s) => s.depth === "draft");
  // V3-12 (SY-5 MO-TH-4): at md (1024–1279), Share and zoom collapse into the overflow ⋯ menu.
  const tight = useSizeClass() === "md";
  return (
    <div
      className="e-isl e-tr ed-isl ed-isl--top"
      role="group"
      aria-label="Share and view"
      data-testid="people-island"
      data-state={hidden ? "closed" : "open"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
    >
      {!tight && (
        <>
          <ZoomButton />
          <span className="ed-div" aria-hidden="true" />
        </>
      )}
      {/* SY-8: the Cloud bundle's avatar spot (SH-14 presence), empty unless it is mounted (#953). */}
      <AvatarSlot />
      <Presence />
      <ExportButton />
      {tight ? <MoreButton /> : <ShareButton />}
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

function Presence() {
  const you = useSession((s) => s.you);
  const people = useSession((s) => s.people);
  const { follow } = useCommands();
  // PP-9: agents are members while they work: yours, and each guest's run on this machine.
  const agents = useAgentMembers();
  if (people.length === 0 && agents.length === 0) return null;
  const everyone: Person[] = [...(you ? [you] : []), ...people, ...agents];
  const { avatars: shown, more, moreLabel } = shareIslandModel({ file: "repo", ready: 0, people: everyone });
  const now = Date.now();
  const n = everyone.filter((p) => !p.agent).length;
  const label = n === 0 ? "An agent is working" : n === 1 ? "1 person here" : `${n} people here`;
  return (
    <span className="ed-avs" role="group" aria-label={label} data-testid="editor-people">
      {shown.map((p, i) => {
        const line = personLine(p, p === you);
        const spark = p.agent && p.working;
        return (
          <button
            key={p.id}
            type="button"
            className="ed-av"
            data-person={spark ? undefined : personColor(p, i)}
            data-agent={spark ? "" : undefined}
            data-idle={isIdle(p, now) ? "" : undefined}
            aria-label={line}
            aria-disabled={!follow || p === you || undefined}
            tabIndex={i === 0 ? 0 : -1}
            title={p === you ? line : follow ? `${line}\nClick to follow` : `${line}\nFollowing arrives with PP-4`}
            data-testid="editor-avatar"
            onClick={() => p !== you && follow?.(p.id)}
          >
            {spark ? null : initials(p.name) || "?"}
          </button>
        );
      })}
      {more > 0 && (
        <span
          className="ed-av ed-av--more"
          title={everyone
            .slice(shown.length)
            .map((p) => personLine(p))
            .join("\n")}
          data-testid="editor-people-more"
        >
          {moreLabel}
        </span>
      )}
    </span>
  );
}

function MoreButton() {
  const open = useView((s) => s.popover === "more");
  const view = useViewApi();
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-more"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label="More: zoom and share"
      data-motion="snap"
      {...tip("Zoom and share")}
      data-testid="editor-more"
      onClick={() => view.getState().toggle("more")}
    >
      ⋯
    </button>
  );
}

function ShareButton() {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  const { share } = useCommands();
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-fillbtn"
      aria-haspopup="dialog"
      aria-expanded={popover === "share"}
      {...tip("Share this project")}
      data-testid="editor-share"
      onClick={() => (share ? share() : view.getState().toggle("share"))}
    >
      Share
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
  const depth = useFileDepth();
  const model = shareIslandModel({ file: "repo", ready }).send;
  const on = "enabled" in model && model.enabled;
  const can = on && (!!commands.handOff || !!commands.loadHandoff) && available;
  // Decisions, 29 Nov: the button says Send to dev (Hand off is a retired term); "I ship code" says Open pull request.
  const word = depth === "repo+code" ? "Open pull request" : "Send to dev";
  const why =
    "reason" in model
      ? model.reason
      : !commands.handOff && !commands.loadHandoff
        ? "Send to dev arrives with its sheet (slice 7, #312)"
        : !available
          ? "Send to dev can't start here yet"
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
