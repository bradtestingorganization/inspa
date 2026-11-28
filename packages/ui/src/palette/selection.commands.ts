/** Selection commands: find, clear, tree navigation, structure edits, select matching, copy/paste style, eyedropper. */
import type { Command } from "../commands.js";
import { TREE_NAV_DIRS, type TreeNavDir } from "../treeNav.js";

export interface SelectCommandsCtx {
  hasSelection: boolean;
  findLayer: () => void;
  clearSelection: () => void;
  /** One element is selected and the layer tree knows it. */
  canTreeNav: boolean;
  treeNav: (dir: TreeNavDir) => void;
}

export function selectCommands(ctx: SelectCommandsCtx): Command[] {
  return [
    { id: "find-layer", title: "Find layer", group: "Selection", keywords: "search filter layers tree element component", shortcut: "find-layer", run: ctx.findLayer },
    { id: "clear", title: "Clear selection", group: "Selection", shortcut: "clear", disabled: !ctx.hasSelection, run: ctx.clearSelection },
    ...([
      ["select-parent", "Select parent", "up ancestor container outer"],
      ["select-child", "Select first child", "down inside inner children"],
      ["select-next", "Select next sibling", "tab right following"],
      ["select-prev", "Select previous sibling", "shift tab left before"],
    ] as const).map(([sid, title, kw]) => ({
      id: sid,
      title,
      group: "Selection",
      keywords: `layer tree navigate ${kw}`,
      shortcut: sid,
      disabled: !ctx.canTreeNav,
      ...(!ctx.canTreeNav ? { reason: "Select an element" } : {}),
      run: () => ctx.treeNav(TREE_NAV_DIRS[sid]),
    })),
  ];
}

export interface StructureCommandsCtx extends Pick<SelectCommandsCtx, "hasSelection"> {
  /** How many elements are multi-selected (0 or 1 = a single selection). */
  multiCount: number;
  /** The server can duplicate / delete elements. */
  canStructureEdit: boolean;
  /** An edit is running. */
  pending: boolean;
  structure: (op: "duplicate" | "delete") => void;
  /** Why "Wrap in stack" is disabled, or null. */
  wrapReason: string | null;
  wrap: () => void;
  /** Why "Unwrap" is disabled, or null. */
  unwrapReason: string | null;
  unwrap: () => void;
  /** A Tidy up plan is ready for the multi-selection (#492). */
  canTidy: boolean;
  /** Why "Tidy up" is disabled, or null. */
  tidyReason: string | null;
  tidy: () => void;
}

export function structureCommands(ctx: StructureCommandsCtx): Command[] {
  const multiOn = ctx.multiCount > 1;
  const cantEdit = !ctx.hasSelection || !ctx.canStructureEdit || ctx.pending;
  return [
    {
      id: "duplicate",
      title: multiOn ? `Duplicate ${ctx.multiCount} elements` : "Duplicate",
      group: "Selection",
      keywords: "copy clone repeat element jsx",
      shortcut: "duplicate",
      disabled: cantEdit,
      run: () => ctx.structure("duplicate"),
    },
    {
      id: "delete-element",
      title: multiOn ? `Delete ${ctx.multiCount} elements` : "Delete element",
      group: "Selection",
      keywords: "remove element jsx backspace",
      shortcut: "delete",
      disabled: cantEdit,
      run: () => ctx.structure("delete"),
    },
    {
      id: "wrap",
      title: "Wrap in stack",
      group: "Selection",
      keywords: "auto layout flex group container stack row column gap",
      shortcut: "wrap",
      disabled: !!ctx.wrapReason || ctx.pending,
      ...(ctx.wrapReason ? { reason: ctx.wrapReason } : {}),
      run: ctx.wrap,
    },
    {
      id: "unwrap",
      title: "Unwrap the selection",
      group: "Selection",
      keywords: "unwrap ungroup remove auto layout wrapper container stack flatten",
      shortcut: "unwrap",
      disabled: !!ctx.unwrapReason || ctx.pending,
      ...(ctx.unwrapReason ? { reason: ctx.unwrapReason } : {}),
      run: ctx.unwrap,
    },
    {
      id: "tidy-up",
      title: "Tidy up the selection",
      group: "Selection",
      keywords: "tidy even out spacing gap margins distribute siblings auto layout token",
      shortcut: "tidy-up",
      disabled: !ctx.canTidy || ctx.pending,
      ...(ctx.tidyReason ? { reason: ctx.tidyReason } : {}),
      run: ctx.tidy,
    },
  ];
}

export interface StyleCommandsCtx extends Pick<SelectCommandsCtx, "hasSelection"> {
  /** An app is open on the canvas. */
  hasApp: boolean;
  /** An edit is running. */
  pending: boolean;
  /** "Select matching" was just run on this line: running it again widens to every instance. */
  matchingAgain: boolean;
  selectMatching: () => void;
  copyStyle: () => void;
  /** What the copied style came from, or null when nothing is copied. */
  styleClipSource: string | null;
  pasteStyle: () => void;
  /** Hide / show (#496): whether the selection is hidden now (the command shows it then). */
  selectionHidden: boolean;
  toggleHidden: () => void;
}

export function styleCommands(ctx: StyleCommandsCtx): Command[] {
  return [
    {
      id: "select-matching",
      title: ctx.matchingAgain ? "Select matching: every instance of the component" : "Select matching",
      group: "Selection",
      keywords: "select all same instances similar layers component rows map batch",
      shortcut: "select-matching",
      disabled: !ctx.hasSelection || !ctx.hasApp,
      run: ctx.selectMatching,
    },
    {
      id: "toggle-hidden",
      title: ctx.selectionHidden ? "Show the selection" : "Hide the selection",
      group: "Selection",
      keywords: "hide show visible visibility display none eye layer toggle",
      shortcut: "toggle-hidden",
      disabled: !ctx.hasSelection || !ctx.hasApp || ctx.pending,
      ...(!ctx.hasSelection ? { reason: "Select an element" } : {}),
      run: ctx.toggleHidden,
    },
    { id: "copy-style", title: "Copy style", group: "Selection", keywords: "copy properties styles tokens clipboard", shortcut: "copy-style", disabled: !ctx.hasSelection, run: ctx.copyStyle },
    {
      id: "paste-style",
      title: ctx.styleClipSource !== null ? `Paste style from ${ctx.styleClipSource}` : "Paste style (copy a style first)",
      group: "Selection",
      keywords: "paste properties styles tokens clipboard match look like",
      shortcut: "paste-style",
      disabled: ctx.styleClipSource === null || !ctx.hasSelection || ctx.pending,
      run: ctx.pasteStyle,
    },
  ];
}

export interface EyedropperCommandsCtx {
  hasApp: boolean;
  eyedropperOn: boolean;
  toggleEyedropper: () => void;
}

export function eyedropperCommands(ctx: EyedropperCommandsCtx): Command[] {
  return [
    {
      id: "eyedropper",
      title: ctx.eyedropperOn ? "Close the eyedropper" : "Eyedropper: pick a colour from the page",
      group: "Selection",
      keywords: "eyedropper colour color picker sample token match",
      shortcut: "eyedropper",
      disabled: !ctx.hasApp,
      run: ctx.toggleEyedropper,
    },
  ];
}
