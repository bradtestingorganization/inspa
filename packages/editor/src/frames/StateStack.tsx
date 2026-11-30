/**
 * The state stack (FR-4; master doc › E04 Frames, anatomy callout 7 and the "Every part, specified" row): the frame's
 * next two states as white sheets behind it, 6 px right and down each, and an ink "+N" pill for the rest. Clicking a
 * sheet brings that state forward (`FrameCommands.switchState`, this frame only): the frame slides in from the sheet's
 * place in 140 ms (at once with reduced motion) and the state it showed tucks in at the back. Simple: the same.
 *
 * The sheets are the kit's `.v-behind` and the pill `.v-stackn` (@inspa/kit/frames.css). They sit before the frame's
 * body in the DOM so the body covers them. Drafts have no states, so no stack. Thumbnails per state are engine #440;
 * until then a sheet is plain white, as the board draws it.
 */
import type { Frame } from "../doc.js";
import { useView } from "../stores.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { stackOf, stateLabelOf } from "./states.js";
import "./frame-states.css";

/** How long a sheet takes to come forward (docs/polish.md: the state stack's slide). */
export const STACK_SLIDE_MS = 140;

function slideForward(sheet: HTMLElement, depth: number) {
  const body = sheet.parentElement?.querySelector<HTMLElement>(":scope > .ed-frame");
  if (!body?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const off = getComputedStyle(sheet).translate;
  const from = off && off !== "none" ? off : `${depth * 6}px ${depth * 6}px`;
  body.animate([{ translate: from }, { translate: "0 0" }], { duration: STACK_SLIDE_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
}

export function StateStack({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  const switchState = useFrameCommands().switchState;
  const simple = useView((s) => s.depth === "simple");
  if (frame.draft || !facts) return null;
  const { sheets, more } = stackOf(facts, simple);
  if (!sheets.length) return null;
  // Deepest first, so the nearer sheet covers the farther one.
  const drawn = sheets.map((s, i) => ({ s, depth: i + 1 })).reverse();
  return (
    <>
      {drawn.map(({ s, depth }) => (
        <button
          key={`${s.kind}:${s.id}`}
          type="button"
          className="v-behind ed-sheet"
          style={{ ["--e-i" as string]: depth }}
          aria-label={`Bring ${stateLabelOf(s, simple)} forward`}
          title={stateLabelOf(s, simple)}
          data-state={s.id}
          data-depth={depth}
          data-testid="editor-frame-sheet"
          disabled={!switchState}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (!switchState) return;
            slideForward(e.currentTarget, depth);
            switchState(frame.id, s.id);
          }}
        />
      ))}
      {more > 0 && (
        <span className="v-stackn ed-stackn" data-testid="editor-frame-stackn" aria-label={`${more} more ${simple ? "looks" : "states"}`}>
          +{more}
        </span>
      )}
    </>
  );
}
