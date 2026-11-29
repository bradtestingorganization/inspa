/**
 * The people island (master doc › E07 Islands, SH-13): 12 px from the top-right, the same 40 px island as the
 * project's. Who you're with and the two ways out: presence (SH-14, only when someone else is here, so solo or
 * offline it holds just the rest), the depth switch (SH-15), Share (SH-16) and Send to dev (SH-17), the one primary
 * button in the window.
 *
 * Controls that can't act yet stay in the Tab order with `aria-disabled` and a tooltip that says why.
 */
import { useRef, type KeyboardEvent } from "react";
import { canHandOff, chooseDepth } from "./keys.js";
import { initials, isIdle, personColor, personLine, presence, type Depth, type Person } from "./session.js";
import { useCommands, useSession, useSessionApi, useView, useViewApi } from "./stores.js";

export function PeopleIsland() {
  const hidden = useView((s) => s.chromeHidden);
  return (
    <div className="e-isl e-tr ed-isl" role="group" aria-label="People" data-testid="people-island" data-hidden={hidden ? "" : undefined} inert={hidden}>
      <Presence />
      <DepthSwitch />
      <ShareButton />
      <HandOff />
    </div>
  );
}

function Presence() {
  const you = useSession((s) => s.you);
  const people = useSession((s) => s.people);
  const { follow } = useCommands();
  if (people.length === 0) return null;
  const everyone: Person[] = you ? [you, ...people] : [...people];
  const { shown, more } = presence(everyone);
  const now = Date.now();
  const label = everyone.length === 1 ? "1 person here" : `${everyone.length} people here`;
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
          +{more}
        </span>
      )}
    </span>
  );
}

const DEPTHS: Array<{ d: Depth; label: string }> = [
  { d: "simple", label: "Simple" },
  { d: "pro", label: "Pro" },
];

/** Simple | Pro as one radio group: one Tab stop, the arrows move between the two (SH-15, ⌘⇧M). */
function DepthSwitch() {
  const depth = useView((s) => s.depth);
  const view = useViewApi();
  const session = useSessionApi();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const pick = (d: Depth, focus = false) => {
    chooseDepth(view, session, d);
    if (focus) refs.current[DEPTHS.findIndex((x) => x.d === d)]?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    pick(depth === "pro" ? "simple" : "pro", true);
  };
  return (
    <span className="ed-seg" role="radiogroup" aria-label="Depth (⌘⇧M)" data-testid="editor-depth" onKeyDown={onKey}>
      {DEPTHS.map(({ d, label }, i) => (
        <button
          key={d}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={depth === d}
          tabIndex={depth === d ? 0 : -1}
          title={`${label} (⌘⇧M)`}
          data-testid={`editor-depth-${d}`}
          onClick={() => pick(d)}
        >
          {label}
        </button>
      ))}
    </span>
  );
}

function ShareButton() {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  const { share } = useCommands();
  return (
    <button
      type="button"
      className="ed-tb ed-press"
      aria-haspopup="dialog"
      aria-expanded={popover === "share"}
      title="Share this project"
      data-testid="editor-share"
      onClick={() => (share ? share() : view.getState().toggle("share"))}
    >
      Share
    </button>
  );
}

function HandOff() {
  const ready = useSession((s) => s.handoff.ready);
  const available = useSession((s) => s.handoff.available);
  const behaviour = useSession((s) => !!s.handoff.behaviour);
  const simple = useView((s) => s.depth === "simple");
  const commands = useCommands();
  const session = useSessionApi();
  const can = !!commands.handOff && available && ready > 0;
  // Decisions, 29 Nov: the button says Send to dev (Hand off is a retired term).
  const word = simple ? "Make it real" : "Send to dev";
  const why =
    ready <= 0
      ? "Nothing to send yet: make a change first"
      : !commands.handOff
        ? "Send to dev arrives with its sheet (slice 7, #312)"
        : !available
          ? "Send to dev can't start in this session"
          : null;
  const count = ready === 1 ? "1 change" : `${ready} changes`;
  return (
    <button
      type="button"
      className="ed-tb ed-handoff"
      data-on={can ? "" : undefined}
      aria-disabled={!can || undefined}
      aria-label={ready > 0 ? `${word}, ${count} ready${behaviour ? ", one changes behaviour" : ""}` : word}
      title={why ?? `${word}: ${count} (⌘⇧↵)`}
      data-testid="editor-handoff"
      onClick={() => {
        if (canHandOff(session, commands)) commands.handOff!();
      }}
    >
      {word}
      {ready > 0 ? <span className="ed-mono ed-handoff-n">{ready}</span> : null}
      {behaviour && ready > 0 ? <span className="ed-amber" aria-hidden="true" data-testid="editor-handoff-behaviour" /> : null}
    </button>
  );
}
