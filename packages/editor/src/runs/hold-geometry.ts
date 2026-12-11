/**
 * RN-4 the canvas hold (#610, master doc › Canvas screens › E11 Runs; DS-Canvas "Agent working", the kit's `.k-agent`
 * and `.k-agentchip`): while a run works, the canvas carries it. What it holds wears the agent's aura and a chip says
 * whose run it is, the agent, the file and the step. These are the pure reads: which runs hold something now, which
 * elements on the canvas they hold, and the chip's words.
 *
 * E11 draws a comet orbiting the box; DS-Canvas (29 Nov) replaced it with an aura, "never a comet or a stripe", and the
 * kit follows DS-Canvas, so the hold is the kit's aura.
 *
 * What a run holds is the element it was sent on (its `src`), seen on the canvas only while it is in the overlay's
 * selection, as for RN-9's wash. Locked elements are never held: agents can never lease them (OV-11). When the
 * engine's leases name what a run holds (#556), they replace `src` here.
 */
import { isLocked } from "../overlay/locks.js";
import type { ElementRef } from "../overlay/selection.js";
import { washTargets } from "./landed.js";
import type { Run } from "./store.js";

/** A run holds what it works on while it runs or lands; one waiting on you has let go (the queue moves on). */
export function holdsNow(r: Pick<Run, "state" | "needs" | "options" | "plan" | "question">): boolean {
  return (r.state === "running" || r.state === "landing") && !r.needs && !r.options && !r.plan && !r.question;
}

export interface Hold {
  key: string;
  run: Run;
  el: ElementRef;
}

/** The elements on the canvas each run holds now, never a locked one. */
export function holds(runs: readonly Run[], selection: readonly ElementRef[], locks: readonly string[] = [], keyOf?: (src: string) => string): Hold[] {
  return runs.flatMap((run) =>
    holdsNow(run)
      ? washTargets(run, selection)
          .filter((el) => !isLocked(locks, el.src, keyOf))
          .map((el) => ({
            key: `${run.id}:${el.frameId}:${el.src}#${el.nth}`,
            run,
            el,
          }))
      : [],
  );
}

/** Whether a landing run held its element just before: its wash takes the aura with it (the collapse, RN-9). */
export function wasHeld(run: Pick<Run, "id">, prev: readonly Run[]): boolean {
  const p = prev.find((r) => r.id === run.id);
  return !!p && holdsNow(p);
}

/**
 * Whose run it is, for the chip (E11 RN-4): "You" on your own, else the teammate's name and their initial for the
 * avatar. A teammate's run with no name says nothing rather than a guess.
 */
export function runWho(run: Pick<Run, "by" | "byName">, you: string | null): { who: string; avatar: string | null } {
  if (run.by === you) return { who: "You", avatar: null };
  const name = run.byName?.trim() ?? "";
  return { who: name, avatar: name ? name.charAt(0).toUpperCase() : null };
}

export interface HoldChip {
  /** The agent's name, drawn in plain ink (<b>). */
  agent: string;
  /** Whose run, the file (else what it works on) and the step, after the agent's name. */
  rest: string;
  /** A teammate's initial for the chip's avatar; none on your own runs. */
  avatar: string | null;
}

/**
 * The chip's words: "Agent · You · InvoiceTable.tsx · step 2 of 3"; only what is known, no git words. On a draft file
 * (`simple`, SY-3) no file or step: "Agent · You · Working on the table" (E11 RN-4, Simple).
 */
export function holdChip(run: Run, el: Pick<ElementRef, "name">, you: string | null, simple = false): HoldChip {
  const { who, avatar } = runWho(run, you);
  const step = !simple && run.step && run.parts ? `step ${run.step} of ${run.parts}` : "";
  const what = simple ? `Working on ${el.name}` : (run.file ?? `on ${el.name}`);
  return {
    agent: run.agent ?? "Agent",
    rest: [who, what, step].filter(Boolean).join(" · "),
    avatar,
  };
}
