/**
 * The two top islands (master doc › E00 Editor overhaul, C03 Canvas):
 *
 * 1. Project island, top left: the mark (the main menu; it turns while an agent works), the project, whether its app
 *    is running, and the step counter, which opens History.
 * 2. People island, top right: who is here, Share, and Hand off with a count of what is ready.
 *
 * Both are kit islands (`.e-isl`, @inspa/kit/islands.css), 12 px from their corners. Hover and press change colour in
 * the same frame; nothing here animates but the popovers (popovers.tsx) and the working mark.
 */
import { useCallback } from "react";
import { Mark } from "./Mark.js";
import { appStateLabel, initials, personColor, stepsLabel, type Person } from "./session.js";
import { useCommands, useSession, useView, useViewApi } from "./stores.js";

/** At most this many avatars; the rest are one "+N". */
const MAX_PEOPLE = 4;

export function ProjectIsland() {
  const project = useSession((s) => s.project);
  const session = useSession((s) => s.session);
  const appState = useSession((s) => s.app.state);
  const cur = useSession((s) => s.cur);
  const working = useSession((s) => s.agent === "working");
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  const toggleMenu = useCallback(() => view.getState().toggle("menu"), [view]);
  const toggleHistory = useCallback(() => view.getState().toggle("history"), [view]);
  const state = appStateLabel(appState);
  return (
    <div className="e-isl e-tl ed-isl" role="group" aria-label="Project" data-testid="project-island">
      <button
        type="button"
        className="e-mark ed-press"
        aria-label={working ? "inspa menu: an agent is working" : "inspa menu"}
        title="inspa menu"
        aria-haspopup="menu"
        aria-expanded={popover === "menu"}
        data-testid="editor-mark"
        onClick={toggleMenu}
      >
        <Mark working={working} />
      </button>
      <span className="e-name" data-testid="editor-project" title={session ? `${project ?? "This project"} · ${session}` : undefined}>
        <b>{project ?? "This project"}</b>
      </span>
      <span className={appState === "running" ? "e-live" : "e-live ed-app-off"} data-state={appState} data-testid="editor-app-state" role="status">
        <span className="ip-kit-dot" aria-hidden="true" />
        {state}
      </span>
      <span className="e-sep" aria-hidden="true" />
      <button
        type="button"
        className="e-name ed-steps ed-press"
        aria-haspopup="dialog"
        aria-expanded={popover === "history"}
        title="History (the session's steps)"
        data-testid="editor-steps"
        onClick={toggleHistory}
      >
        {stepsLabel(cur)}
      </button>
    </div>
  );
}

export function PeopleIsland() {
  const you = useSession((s) => s.you);
  const people = useSession((s) => s.people);
  const ready = useSession((s) => s.handoff.ready);
  const available = useSession((s) => s.handoff.available);
  const { share, handOff } = useCommands();
  const everyone: Person[] = you ? [you, ...people] : [...people];
  const shown = everyone.slice(0, MAX_PEOPLE);
  const more = everyone.length - shown.length;
  const canHandOff = !!handOff && available && ready > 0;
  return (
    <div className="e-isl e-tr ed-isl" role="group" aria-label="People" data-testid="people-island">
      {everyone.length > 0 && (
        <span className="ip-kit-avs" role="group" aria-label={everyone.length === 1 ? "1 person here" : `${everyone.length} people here`} data-testid="editor-people">
          {shown.map((p, i) => (
            <span key={p.id} className="ip-kit-av" data-person={personColor(p, i)} role="img" aria-label={p === you ? `${p.name} (you)` : p.name} title={p === you ? `${p.name} (you)` : p.name}>
              {initials(p.name) || "?"}
            </span>
          ))}
          {more > 0 && (
            <span className="ip-kit-av ip-kit-av--more" title={everyone.slice(MAX_PEOPLE).map((p) => p.name).join("\n")}>
              +{more}
            </span>
          )}
        </span>
      )}
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
        disabled={!share}
        title={share ? "Share this project" : "Share arrives with the sheets (#312)"}
        data-testid="editor-share"
        onClick={share}
      >
        Share
      </button>
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm ed-handoff"
        disabled={!canHandOff}
        title={!handOff ? "Hand off arrives with its sheet (C09, #312)" : ready > 0 ? `Hand off ${ready === 1 ? "1 change" : `${ready} changes`}` : "Nothing to hand off yet"}
        data-testid="editor-handoff"
        onClick={handOff}
      >
        Hand off{ready > 0 ? <span className="ed-count"> {ready}</span> : null}
      </button>
    </div>
  );
}
