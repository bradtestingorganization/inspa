/**
 * IN-4 Applies to (#547, master doc › E09 Inspector): which instances a Design-tab edit reaches, for a component
 * instance. This one, Like this (the same component and props, here and in total) and Component (the file, every use).
 * Pure; unit-tested in appliesToModel.test.ts.
 *
 * - The default is Like this (V3-07, AU-6) when a prop or className can carry the edit (an instance write at its call site), and
 *   Component otherwise (E09 "Every part, specified").
 * - Today every Design write goes to the element's own source line, which for an instance is inside the component's
 *   file: it changes every use. So until the host can write at a call site (`canCarry`), This one and Like this are
 *   shown in place but can't be picked, and the default is Component. The control never claims a reach the write
 *   doesn't have.
 * - Counts come from the layers tree and the uses count (layers/matchingCount.ts); unknown, they are left out, never
 *   guessed.
 * - There is no Simple "Just this" variant: Decisions 29 Nov (Files, not modes) removes Simple.
 * - V3-07 (1 Dec) names the Component choice "Everywhere" (This one · Like this n · Everywhere n); its id stays
 *   `component`, so its test id is still editor-applies-component.
 */
import type { LayerNode } from "@inspa/protocol";
import { likeThisCount, matchingCount } from "../layers/matchingCount.js";
import { nodeOfRef } from "../layers/tree.js";
import type { BlastTarget } from "../usedOn.js";
import { parseSrcLocation } from "../usedOn.js";

export type AppliesTo = "one" | "like" | "component";

export interface AppliesOption {
  id: AppliesTo;
  label: string;
  /** The count shown after the label (Like this: here; Component: every use), when known. */
  count?: number;
  /** Why it can't be picked now; omitted when it can. */
  disabled?: string;
}

export interface AppliesFacts {
  /** A prop or className can carry the edit at the instance's call site (the host can write there). */
  canCarry: boolean;
  /** Instances like this one (same call site and props) on this screen, when known. */
  likeThis?: number | undefined;
  /** The component's uses across the app, when known. */
  uses?: number | undefined;
}

/** Why This one and Like this can't be picked when nothing at the call site can carry the edit. */
export const NO_CALL_SITE = "Editing one instance needs a write at its call site, which this editor can't make yet: edits change the component";

/**
 * The counts for the segments, from what the editor already has: Like this from the frame's layers tree (the
 * instances with the selection's source and call site, layers/matchingCount.ts, not a second counter), Component from
 * the component's uses across the app (`/api/usages`). Each is left out when it isn't known: no tree yet, a truncated
 * tree, the selection not in it, or no uses count. Never guessed.
 */
export function appliesCounts(
  tree: { nodes: readonly LayerNode[]; truncated: boolean } | null,
  el: { src: string; nth: number; usage?: string | undefined },
  uses: number | undefined,
): Pick<AppliesFacts, "likeThis" | "uses"> {
  const out: Pick<AppliesFacts, "likeThis" | "uses"> = {};
  if (uses !== undefined) out.uses = uses;
  const node = tree && !tree.truncated ? nodeOfRef(tree.nodes, el.src, el.nth) : null;
  // The one like-this count (layers/matchingCount.ts likeThisCount), the number the selection bar shows too (#1191).
  const like = node && node.kind === "component" && node.component ? likeThisCount(tree, el) : null;
  if (like !== null) {
    out.likeThis = like;
    // Everywhere counts what an edit changes, like Like this: every instance, never fewer than this screen holds (AU-6:
    // the uses count is call sites, so StatusPill read "Everywhere 1" beside "Like this 12"). Everywhere ≥ Like this.
    const c = matchingCount(tree!.nodes, node!.id, { truncated: tree!.truncated });
    if (uses !== undefined) out.uses = Math.max(uses, c?.component ?? 0, like);
  }
  return out;
}

/**
 * The default: Like this when a prop or className can carry the edit at the call site, else Component. V3-07 state 1
 * ("At rest") draws Like this checked; never Everywhere when an instance edit can be made, so a first edit doesn't
 * change every use (AU-6, #1255).
 */
export function defaultAppliesTo(canCarry: boolean): AppliesTo {
  return canCarry ? "like" : "component";
}

/** The segments, in the board's order. */
export function appliesOptions(f: AppliesFacts): AppliesOption[] {
  const off = f.canCarry ? {} : { disabled: NO_CALL_SITE };
  const like: AppliesOption = { id: "like", label: "Like this", ...off };
  if (f.likeThis !== undefined) like.count = f.likeThis;
  const component: AppliesOption = { id: "component", label: "Everywhere" };
  if (f.uses !== undefined) component.count = f.uses;
  return [{ id: "one", label: "This one", ...off }, like, component];
}

/** The choice that holds: `chosen` when it can be picked, else the default. */
export function validAppliesTo(chosen: AppliesTo | null, f: AppliesFacts): AppliesTo {
  const opt = chosen ? appliesOptions(f).find((o) => o.id === chosen) : undefined;
  return opt && !opt.disabled ? opt.id : defaultAppliesTo(f.canCarry);
}

/**
 * What an edit at this reach writes to, for Used on's outlines (IN-11): Component, the component's whole file; This
 * one and Like this, the instance's own line. Null when `src` isn't a `file:line` source.
 */
export function appliesTarget(choice: AppliesTo, src: string): BlastTarget | null {
  const loc = parseSrcLocation(src);
  if (!loc) return null;
  return choice === "component" ? { file: loc.file } : { file: loc.file, line: loc.line };
}
