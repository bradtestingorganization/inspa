/**
 * Pinned states (`pin-…`, #440, FR-10) for the check pass (#444, RN-11 › Render): a pin's recipe from the canvas
 * workspace, and its replay in a headless page (`inspa:restore-state` to the overlay, which answers its own window when
 * not framed), as the canvas shots do (canvas-shot-api).
 */
import { loadWorkspace } from "@inspa/core";
import { PROTOCOL_VERSION, type StateRecipe } from "@inspa/protocol";

/** The recipes of the pinned states `ids` names that the canvas workspace under `root` still holds. */
export async function pinnedRecipes(root: string, ids: readonly string[]): Promise<Map<string, StateRecipe>> {
  const out = new Map<string, StateRecipe>();
  const wanted = new Set(ids.filter((id) => id.startsWith("pin-")));
  if (!wanted.size) return out;
  try {
    const { workspace } = await loadWorkspace(root);
    for (const screen of workspace.screens) {
      for (const pin of screen.pinned ?? []) if (wanted.has(pin.id) && !out.has(pin.id)) out.set(pin.id, pin.recipe);
    }
  } catch {
    // No workspace (or an unreadable one): no pins.
  }
  return out;
}

/** How a replay went: `ok`, or why not (the overlay's reason, or `noAnswer` when nothing in the page answered). */
export interface ReplayAnswer {
  ok: boolean;
  reason?: string;
  step?: number;
  noAnswer?: true;
}

/** Replay `recipe` in a loaded page; waits at most `timeoutMs` for the overlay's answer. */
export async function replayRecipe(page: { evaluate(script: string): Promise<unknown> }, recipe: StateRecipe, timeoutMs: number): Promise<ReplayAnswer> {
  const id = `check-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const msg = JSON.stringify({ type: "inspa:restore-state", version: PROTOCOL_VERSION, id, recipe });
  // A string script: this package has no DOM types.
  return (await page.evaluate(
    `new Promise((resolve) => {
      const t = setTimeout(() => resolve({ ok: false, noAnswer: true }), ${Math.max(0, Math.round(timeoutMs))});
      addEventListener("message", function on(e) {
        const d = e.data;
        if (!d || d.type !== "inspa:state-restored" || d.id !== ${JSON.stringify(id)}) return;
        clearTimeout(t);
        removeEventListener("message", on);
        resolve({ ok: !!d.ok, reason: d.reason, step: d.step });
      });
      window.postMessage(${msg}, "*");
    })`,
  )) as ReplayAnswer;
}
