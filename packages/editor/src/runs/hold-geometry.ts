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
import type { Run } from "./store.js";

/** A run holds what it works on while it runs or lands; one waiting on you has let go (the queue moves on). */
export function holdsNow(r: Pick<Run, "state" | "needs" | "options" | "question">): boolean {
  return (r.state === "running" || r.state === "landing") && !r.needs && !r.options && !r.question;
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
