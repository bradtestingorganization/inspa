/**
 * The people island (master doc › E07 Islands, SH-13): 12 px from the top-right, the same 40 px island as the
 * project's. Who you're with and the two ways out: presence (SH-14, only when someone else is here, so solo or
 * offline it holds just the rest), Export ▾ on an HTML/CSS project (C07, export/ExportMenu.tsx), Share (SH-16) and the primary action (SH-17: "Make it real" in a draft file, "Send to
 * dev" in a repo file), the one primary button in the window. There is no depth switch: depth follows the file (SY-3).
 *
 * Controls that can't act yet stay in the Tab order with `aria-disabled` and a tooltip that says why.
 */
import { useSizeClass } from "./windowSize.js";
import { ExportButton } from "./export/ExportMenu.js";
import { tip } from "./surfaces/tips.js";
import { toast } from "./surfaces/toasts.js";
import { canHandOff, openHandoff } from "./keys.js";
import { initials, isIdle, personColor, personLine, presence, type Person } from "./session.js";
import { useAgentMembers } from "./people/guests.js";
import { useCommands, useSession, useSessionApi, useView, useViewApi } from "./stores.js";

export function PeopleIsland() {
  const hidden = useView((s) => s.chromeHidden);
  return (
    <div className="e-isl e-tr ed-isl" role="group" aria-label="People" data-testid="people-island" data-hidden={hidden ? "" : undefined} inert={hidden}>
      <Presence />
      <ExportButton />
      <ShareButton />
      <HandOff />
    </div>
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
  const { shown, more } = presence(everyone);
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
          +{more}
        </span>
      )}
    </span>
  );
}

function ShareButton() {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  const { share } = useCommands();
  // SY-5: under 1280 px Share folds into the island's ⋯.
  const tight = useSizeClass() === "tight";
  return (
    <button
      type="button"
      className="ed-tb ed-press"
      aria-haspopup="dialog"
      aria-expanded={popover === "share"}
      {...tip("Share this project")}
      data-testid="editor-share"
      aria-label={tight ? "More: Share this project" : undefined}
      onClick={() => (share ? share() : view.getState().toggle("share"))}
    >
      {tight ? "⋯" : "Share"}
    </button>
  );
}

/**
 * The people island's "Make it real" on a draft canvas (Terms › Make it real: "Frame menu, people island in drafts"):
 * it opens the repo picker of the canvas's one blank draft (MakeRealChip on its header). With several, the person
 * picks the draft on its own header; with none there is nothing to link yet. The picker drops from `from` (the button
 * pressed), so it shows even when the draft is off-screen.
 */
export function makeItReal(from?: Element | null, root: ParentNode = document): void {
  const chips = root.querySelectorAll<HTMLButtonElement>('[data-testid="editor-frame-make-real"]');
  if (chips.length === 1) {
    const r = from?.getBoundingClientRect();
    if (r) chips[0]!.dataset.anchor = `${Math.round(r.left)},${Math.round(r.bottom + 4)}`;
    return chips[0]!.click();
  }
  toast(chips.length ? "Several drafts here: use Make it real on the one you want" : "Nothing to make real yet: start a draft first");
}

function HandOff() {
  const ready = useSession((s) => s.handoff.ready);
  const available = useSession((s) => s.handoff.available);
  const behaviour = useSession((s) => !!s.handoff.behaviour);
  const simple = useView((s) => s.depth === "simple");
  const commands = useCommands();
  const session = useSessionApi();
  const view = useViewApi();
  const can = simple || ((!!commands.handOff || !!commands.loadHandoff) && available && ready > 0);
  // Decisions, 29 Nov: the button says Send to dev (Hand off is a retired term).
  const ship = useView((s) => s.shipCode);
  const word = simple ? "Make it real" : ship ? "Open pull request" : "Send to dev";
  const why = simple
    ? "Make it real: link this draft to a repo"
    : ready <= 0
      ? "Nothing to send yet: make a change first"
      : !commands.handOff && !commands.loadHandoff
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
      aria-label={ready > 0 && !simple ? `${word}, ${count} ready${behaviour ? ", one changes behaviour" : ""}` : word}
      {...tip(why ?? `${word}: ${count}`, simple ? undefined : "⌘⇧↵")}
      data-testid="editor-handoff"
      onClick={(e) => {
        // Decisions › Words: in a draft, "Make it real" only links the draft to a repo, never the hand-off.
        if (simple) return makeItReal(e.currentTarget);
        if (canHandOff(session, commands)) openHandoff(view, commands);
      }}
    >
      {word}
      {ready > 0 && !simple ? <span className="ed-mono ed-handoff-n">{ready}</span> : null}
      {behaviour && ready > 0 && !simple ? <span className="ed-amber" aria-hidden="true" data-testid="editor-handoff-behaviour" /> : null}
    </button>
  );
}
