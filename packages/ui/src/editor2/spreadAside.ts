/**
 * Spread's neighbours (E04 FR-7: "frames already there move aside and come back on Collapse").
 *
 * Spreading a screen's states makes room: `setScreenStates` moves every screen the new row would cover to the right.
 * `asideOf` records which screens moved and from where; `putBack` returns them on Collapse. A screen only comes back
 * when it is still where Spread left it (the person didn't move it since) and its old place is clear, so Collapse never
 * drops a frame on top of another. The record is the host's memory of this person's Spread, never the saved layout.
 */
import { boundsOf, moveScreens, type Screen, type WorkspaceDoc } from "../canvasModel.js";

/** One screen Spread moved aside: where it was (`from`) and where Spread put it (`to`), in canvas px. */
export interface Aside {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** The screens other than `screen` whose position differs between `before` and `after` (the ones Spread moved aside). */
export function asideOf(before: WorkspaceDoc, after: WorkspaceDoc, screen: string): Aside[] {
  const was = new Map(before.screens.map((s) => [s.id, s]));
  const out: Aside[] = [];
  for (const s of after.screens) {
    const b = was.get(s.id);
    if (s.id === screen || !b || (b.x === s.x && b.y === s.y)) continue;
    out.push({ id: s.id, from: { x: b.x, y: b.y }, to: { x: s.x, y: s.y } });
  }
  return out;
}

/** Merge a second Spread's moves into the first's: a screen moved twice keeps its first `from`. */
export function mergeAside(prev: readonly Aside[], next: readonly Aside[]): Aside[] {
  const byId = new Map(prev.map((a) => [a.id, a]));
  for (const a of next) {
    const p = byId.get(a.id);
    byId.set(a.id, p ? { ...a, from: p.from } : a);
  }
  return [...byId.values()];
}

const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Collapse: move each recorded screen back to where it was before Spread, left to right, if it is still where Spread
 * put it and its old place doesn't cover another screen (with its row of states). Anything else stays put.
 */
export function putBack(doc: WorkspaceDoc, aside: readonly Aside[]): WorkspaceDoc {
  let out = doc;
  for (const a of [...aside].sort((p, q) => p.from.x - q.from.x)) {
    const s = out.screens.find((x) => x.id === a.id);
    if (!s || s.x !== a.to.x || s.y !== a.to.y) continue;
    const back: Screen = { ...s, x: a.from.x, y: a.from.y };
    const box = boundsOf([back])!;
    if (out.screens.some((o) => o.id !== s.id && hit(box, boundsOf([o])!))) continue;
    out = moveScreens(out, [s.id], a.from.x - s.x, a.from.y - s.y);
  }
  return out;
}
