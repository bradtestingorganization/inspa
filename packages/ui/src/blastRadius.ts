/**
 * Blast radius (#233; master doc › Designer panel P0-8, C04 select and edit), the selection half: what the old shell's
 * selection writes to (`blastTarget`) and which file it is on (`usedOnTarget`). The screens they reach (`usedOn`,
 * `affectedScreens`, `planTargets`) are @inspa/editor's (packages/editor/src/usedOn.ts), shared by both shells.
 *
 * What an edit writes to (`blastTarget`): with Applies to: Component, the component's file (every line of it, as the
 * definition is shared by every use); otherwise the one source line it edits (an instance's call site, or a plain
 * element), which is all that changes there.
 *
 * Used on (#233 part 3; master doc › E09 Inspector IN-11, C04): the inspector names every screen the selection's
 * component is on (`usedOnTarget`), at every Applies to, and outlines the ones this edit changes.
 */
import { parseSrcLocation, type BlastTarget } from "@inspa/editor";
import type { EditSelection, MultiEditSelection } from "./protocol.js";

/**
 * What the Design panel's edit of `target` writes to: the component's file at Component scope, else the edited line.
 * A multi-selection (several sites at once) has no single blast radius: null.
 */
export function blastTarget(target: EditSelection | MultiEditSelection | null | undefined): BlastTarget | null {
  if (!target) return null;
  if ("also" in target && target.also?.length) return null;
  const loc = parseSrcLocation(target.src);
  if (!loc) return null;
  return target.scope === "component" && target.usage ? { file: loc.file } : loc;
}

/**
 * The file the selection's component is written in, for Used on: its definition's file at either Applies to (an
 * instance's `definition`, else `src`); a plain element's own file. Null for a multi-selection or a malformed src.
 */
export function usedOnTarget(target: EditSelection | MultiEditSelection | null | undefined): BlastTarget | null {
  if (!target) return null;
  if ("also" in target && target.also?.length) return null;
  const loc = parseSrcLocation(target.definition ?? target.src);
  return loc ? { file: loc.file } : null;
}

/** `Changes 3 screens`: the strip's heading. */
export function blastLabel(n: number): string {
  return `Changes ${n} screen${n === 1 ? "" : "s"}`;
}
