/**
 * Command palette and keyboard shortcuts (#270). Pure: the shortcut map, matching a key event to
 * a shortcut, formatting keys per platform, and the palette's fuzzy matcher. Unit-tested.
 */

import { isCurrent, type PageItem } from "./pages.js";

export type ShortcutId =
  | "palette"
  | "cheatsheet"
  | "undo"
  | "redo"
  | "clear"
  | "send"
  | "zoom-reset"
  | "zoom-in"
  | "zoom-out"
  | "viewport-1"
  | "viewport-2"
  | "viewport-3"
  | "note"
  | "copy-style"
  | "paste-style"
  | "find-layer"
  | "duplicate"
  | "delete"
  | "wrap"
  | "unwrap"
  | "tidy-up"
  | "peek-before"
  | "eyedropper"
  | "draw"
  | "select-matching"
  | "toggle-hidden"
  | "select-child"
  | "select-parent"
  | "select-next"
  | "select-prev"
  | "ticket"
  | "wheel"
  | "lock"
  | "activity"
  | "frame"
  | "sketch-4";

export interface Shortcut {
  id: ShortcutId;
  /** `mod` is ⌘ on macOS and Ctrl elsewhere, e.g. `mod+shift+z`, `1`, `?`. */
  keys: string;
  label: string;
}

/** Every workspace shortcut, in cheat-sheet order. */
export const SHORTCUTS: Shortcut[] = [
  { id: "palette", keys: "mod+k", label: "Command palette" },
  { id: "cheatsheet", keys: "?", label: "Keyboard shortcuts" },
  { id: "undo", keys: "mod+z", label: "Undo" },
  { id: "redo", keys: "mod+shift+z", label: "Redo" },
  { id: "clear", keys: "escape", label: "Clear selection" },
  { id: "send", keys: "mod+enter", label: "Send the prompt to the agent" },
  { id: "zoom-reset", keys: "mod+0", label: "Reset zoom" },
  { id: "zoom-in", keys: "mod+=", label: "Zoom in" },
  { id: "zoom-out", keys: "mod+-", label: "Zoom out" },
  { id: "viewport-1", keys: "1", label: "Desktop viewport" },
  { id: "viewport-2", keys: "2", label: "Tablet viewport" },
  { id: "viewport-3", keys: "3", label: "Phone viewport" },
  { id: "note", keys: "n", label: "Note tool: pin a note to an element" },
  { id: "copy-style", keys: "mod+alt+c", label: "Copy style of the selection" },
  { id: "paste-style", keys: "mod+alt+v", label: "Paste style onto the selection" },
  { id: "find-layer", keys: "mod+f", label: "Find layer" },
  { id: "duplicate", keys: "mod+d", label: "Duplicate the selection" },
  { id: "delete", keys: "delete", label: "Delete the selection (Delete or Backspace)" },
  { id: "wrap", keys: "shift+a", label: "Wrap the selected siblings in a stack" },
  { id: "unwrap", keys: "mod+shift+g", label: "Unwrap the selection" },
  { id: "tidy-up", keys: "alt+shift+t", label: "Tidy up: even out the selected siblings' spacing as one gap" },
  { id: "peek-before", keys: "\\", label: "Peek: hold \\ to see the screen before the current change" },
  { id: "eyedropper", keys: "i", label: "Eyedropper: pick a colour from the page" },
  { id: "draw", keys: "p", label: "Pen: sketch boxes, arrows and notes for the agent (then 1–4: pen, box, arrow, note)" },
  { id: "select-matching", keys: "mod+alt+a", label: "Select matching (again: every instance of the component)" },
  { id: "toggle-hidden", keys: "mod+shift+h", label: "Hide / show the selection (display: none)" },
  // The omnibar's verbs at the pointer (#1359, #1360, ui-revamp §11.5 and §11.6).
  { id: "ticket", keys: "t", label: "Create a ticket from the selection" },
  { id: "wheel", keys: "q", label: "The wheel: hold, move toward Ask, Options, Note, Ticket, Check or Open, release" },
  // Designer controls (Ink v8): L locks the selection from the agent, and unlocks it.
  { id: "lock", keys: "l", label: "Lock the selection from the agent (again: unlock)" },
  { id: "activity", keys: "mod+`", label: "Show or hide the agent's activity" },
  // Ink v8 keyboard map: F draws a frame on the canvas; while sketching, 1–4 pick pen, box, arrow, note.
  { id: "frame", keys: "f", label: "Frame: a new screen on the canvas, to block out and Build (focused on a screen: full screen)" },
  { id: "sketch-4", keys: "4", label: "While sketching: note (1 pen, 2 box, 3 arrow)" },
  // Tree navigation (#504), Figma-style.
  { id: "select-child", keys: "enter", label: "Select first child" },
  { id: "select-parent", keys: "shift+enter", label: "Select parent" },
  { id: "select-next", keys: "tab", label: "Select next sibling" },
  { id: "select-prev", keys: "shift+tab", label: "Select previous sibling" },
];

export const shortcutKeys = (id: ShortcutId): string => SHORTCUTS.find((s) => s.id === id)!.keys;

/** Shortcuts that still work while typing in a field: ⌘K opens the palette, ⌘Enter sends. */
export const WORKS_WHILE_TYPING: ReadonlySet<ShortcutId> = new Set(["palette", "send"]);

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function isMac(platform: string | undefined = typeof navigator !== "undefined" ? navigator.platform : ""): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform ?? "");
}

/**
 * The shortcut a keydown means, or null. ⌘ and Ctrl both count as `mod` (so ⌘Z works on a Mac
 * and Ctrl+Z everywhere); Ctrl+Y also redoes, Windows-style.
 */
export function shortcutOf(e: KeyLike): ShortcutId | null {
  const mod = e.metaKey || e.ctrlKey;
  if (e.altKey) {
    // Tidy up (#492): ⌥⇧T, Alt+Shift+T (⌥⇧ makes it ˇ on a Mac).
    if (!mod && e.shiftKey && ["t", "ˇ"].includes(e.key.toLowerCase())) return "tidy-up";
    // Copy / paste style (#306): ⌥⌘C / ⌥⌘V, Ctrl+Alt+C / V. On a Mac ⌥ turns C into ç and V into √.
    if (!mod || e.shiftKey) return null;
    const k = e.key.toLowerCase();
    if (k === "c" || k === "ç") return "copy-style";
    if (k === "v" || k === "√") return "paste-style";
    // Select matching (#445): ⌥⌘A (⌥ makes it å on a Mac), Ctrl+Alt+A.
    if (k === "a" || k === "å") return "select-matching";
    return null;
  }
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod) {
    if (key === "k" && !e.shiftKey) return "palette";
    // The agent's activity (Ink v8): ⌃` / ⌘` / Ctrl+`, as terminals have it.
    if (key === "`") return "activity";
    if (key === "f" && !e.shiftKey) return "find-layer";
    if (key === "d" && !e.shiftKey) return "duplicate";
    if (key === "g" && e.shiftKey) return "unwrap";
    if (key === "h" && e.shiftKey) return "toggle-hidden";
    if (key === "z") return e.shiftKey ? "redo" : "undo";
    if (key === "y" && e.ctrlKey && !e.metaKey) return "redo";
    if (key === "Enter") return "send";
    if (key === "0") return "zoom-reset";
    if (key === "=" || key === "+") return "zoom-in";
    if (key === "-" || key === "_") return "zoom-out";
    return null;
  }
  if (key === "Escape") return "clear";
  // Duplicate / delete (#381): Delete and Backspace both remove the selection.
  if (/^(delete|backspace)$/i.test(key) && !e.shiftKey) return "delete";
  if (key === "?") return "cheatsheet";
  // The omnibar (#1357): `/` opens it too (Shift+7 on some keyboards, so Shift is not looked at).
  // `useShortcuts` never takes a bare key while typing.
  if (key === "/") return "palette";
  if (!e.shiftKey && (key === "1" || key === "2" || key === "3")) return `viewport-${key}` as ShortcutId;
  if (!e.shiftKey && key === "n") return "note";
  if (e.shiftKey && key === "a") return "wrap";
  if (!e.shiftKey && key === "i") return "eyedropper";
  // Peek before (#1369): B, held. The release is handled where the peek lives (Peek.tsx).
  // Ink v8 keyboard map: hold \ to peek, P for the pen.
  if (!e.shiftKey && key === "\\") return "peek-before";
  if (!e.shiftKey && key === "p") return "draw";
  // Tickets (#1359): T drafts a ticket from the selection. The wheel (#1360): Q, held; its release is handled in Wheel.tsx.
  if (!e.shiftKey && key === "t") return "ticket";
  if (!e.shiftKey && key === "q") return "wheel";
  if (!e.shiftKey && key === "l") return "lock";
  if (!e.shiftKey && key === "f") return "frame";
  if (!e.shiftKey && key === "4") return "sketch-4";
  // Tree navigation (#504): Enter / Shift+Enter or \\ / Tab / Shift+Tab.
  if (key === "Enter") return e.shiftKey ? "select-parent" : "select-child";
  if (key === "Tab") return e.shiftKey ? "select-prev" : "select-next";
  return null;
}

const MAC_NAMES: Record<string, string> = { mod: "⌘", shift: "⇧", alt: "⌥", enter: "↩", tab: "⇥", escape: "Esc", "-": "−", "=": "+" };
const PC_NAMES: Record<string, string> = { mod: "Ctrl", shift: "Shift", alt: "Alt", enter: "Enter", escape: "Esc", "-": "−", "=": "+" };

/** `mod+shift+z` → `⇧⌘Z` on macOS, `Ctrl+Shift+Z` elsewhere. */
export function formatKeys(keys: string, mac: boolean = isMac()): string {
  const parts = keys.split("+").map((p) => (p === "" ? "+" : p));
  const names = mac ? MAC_NAMES : PC_NAMES;
  const label = (p: string) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1));
  if (mac) {
    const order = ["shift", "alt", "mod"];
    const mods = order.filter((m) => parts.includes(m)).map(label);
    const rest = parts.filter((p) => !order.includes(p)).map(label);
    return [...mods, ...rest].join("");
  }
  return parts.map(label).join("+");
}

/**
 * Fuzzy score of `query` against `text`: every query character must appear in order (case
 * insensitive). Higher is better; null = no match. Rewards a prefix, word starts, and
 * consecutive runs; penalises gaps. An empty query matches everything with 0.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (t.includes(q)) {
    const at = t.indexOf(q);
    const wordStart = at === 0 || /[\s/·:\-_.]/.test(t[at - 1]!);
    return 1000 - at + (at === 0 ? 200 : 0) + (wordStart ? 100 : 0) - (t.length - q.length) * 0.1;
  }
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    if (found === prev + 1) score += 15;
    else score -= Math.min(found - ti, 10);
    if (found === 0 || /[\s/·:\-_.]/.test(t[found - 1]!)) score += 10;
    prev = found;
    ti = found + 1;
  }
  return score;
}

export interface Command {
  id: string;
  title: string;
  /** Extra words that match (not shown), e.g. "back revert" for Undo. */
  keywords?: string;
  /** A group shown on the right, e.g. "History". */
  group?: string;
  /** Shortcut shown next to the command. */
  shortcut?: ShortcutId;
  disabled?: boolean;
  /** Why it is disabled, shown in the palette (e.g. "Select 2+ siblings"). */
  reason?: string;
  /**
   * Where the omnibar lists it (#1357, ui-revamp §11.2). Absent = under Commands. `find` = a place
   * to go, under Find (give it a `kind`). `recent` = a saved prompt (a recipe): with the recent
   * prompts while the input is empty, under Commands once something is typed.
   */
  section?: "find" | "recent";
  /** For a `find` row: what it is. `@` narrows the omnibar to components and tokens. */
  kind?: FindKind;
  /** A quiet second part of the row, e.g. a layer's `file:line` or a token's value. */
  detail?: string;
  /**
   * The omnibar puts this text in its input instead of running the command (a recipe on the
   * canvas home, where there is no composer to fill, #1381). `run` is then never called.
   */
  fill?: string;
  run: () => void;
}

/** What a Find row of the omnibar goes to (#1357). `ticket` (#1359): an open issue, listed after `#` only. */
export type FindKind = "screen" | "layer" | "component" | "token" | "ticket";

/** The commands matching `query` with their scores, best first; ties keep their original order. */
export function rankCommands<T extends Pick<Command, "title" | "keywords">>(commands: readonly T[], query: string): Array<{ command: T; score: number }> {
  const scored: Array<{ c: T; s: number; i: number }> = [];
  commands.forEach((c, i) => {
    const title = fuzzyScore(query, c.title);
    const kw = c.keywords ? fuzzyScore(query, c.keywords) : null;
    const s = title === null ? (kw === null ? null : kw - 50) : kw === null ? title : Math.max(title, kw - 50);
    if (s !== null) scored.push({ c, s, i });
  });
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).map((x) => ({ command: x.c, score: x.s }));
}

/** The commands matching `query`, best first; ties keep their original order. */
export function matchCommands<T extends Pick<Command, "title" | "keywords">>(commands: T[], query: string): T[] {
  return rankCommands(commands, query).map((x) => x.command);
}

/**
 * "Go to a route" commands (#270, over #264's Pages): one per page the Pages tab lists, plus
 * back/forward. A dynamic route (`/users/:id`) needs a value, so its command opens the Pages
 * tab instead of navigating. The current page is shown but disabled.
 */
export function routeCommands(opts: {
  items: Array<Pick<PageItem, "route" | "label" | "dynamic" | "origin">>;
  current: string | null;
  enabled: boolean;
  canBack: boolean;
  canForward: boolean;
  open: (route: string) => void;
  showPages: () => void;
  back: () => void;
  forward: () => void;
}): Command[] {
  const { items, current, enabled } = opts;
  const out: Command[] = items.map((i) => {
    const here = isCurrent(i, current);
    const name = i.label !== i.route ? `${i.label} (${i.route})` : i.route;
    return {
      id: `route-${i.origin}-${i.route}`,
      title: i.dynamic ? `Go to ${name}: fill in the value` : `Go to ${name}`,
      group: "Pages",
      keywords: `route page navigate open ${i.route}`,
      section: "find" as const,
      kind: "screen" as const,
      disabled: !enabled || here,
      run: i.dynamic ? opts.showPages : () => opts.open(i.route),
    };
  });
  out.push(
    { id: "route-back", title: "Go back a page", group: "Pages", keywords: "route history previous", disabled: !enabled || !opts.canBack, run: opts.back },
    { id: "route-forward", title: "Go forward a page", group: "Pages", keywords: "route history next", disabled: !enabled || !opts.canForward, run: opts.forward },
  );
  return out;
}

/**
 * "Create component…" (#408): turn the selected element into a new component file. Disabled
 * without a single selection or while an edit runs; the dialog asks for the name.
 */
export function createComponentCommand(opts: { label: string | null; enabled: boolean; open: () => void }): Command {
  return {
    id: "create-component",
    title: opts.label ? `Create component from ${opts.label}…` : "Create component… (select an element first)",
    group: "Selection",
    keywords: "extract component refactor new file reusable make component from selection",
    disabled: !opts.enabled || !opts.label,
    run: opts.open,
  };
}

/** What "Wrap in stack" (#367) needs from each selected element. */
export interface WrapCandidate {
  src: string;
  usage?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

const fileOf = (src: string) => /^(.+?):\d+(?::\d+)?$/.exec(src.trim())?.[1] ?? src;

/**
 * "Wrap in stack" (#367): the items to send (each element at its call site, with its rect), or
 * why it is disabled. Two or more elements from one file; the server checks they are siblings.
 */
export function wrapState(selected: readonly WrapCandidate[]): { items: Array<{ src: string; rect?: WrapCandidate["rect"] }> } | { reason: string } {
  const seen = new Set<string>();
  const items: Array<{ src: string; rect?: WrapCandidate["rect"] }> = [];
  for (const s of selected) {
    const src = s.usage ?? s.src;
    if (seen.has(src)) continue;
    seen.add(src);
    items.push({ src, ...(s.rect ? { rect: s.rect } : {}) });
  }
  if (items.length < 2) return { reason: "Shift-click 2 or more siblings to wrap them" };
  const file = fileOf(items[0]!.src);
  if (items.some((i) => fileOf(i.src) !== file)) return { reason: "The selected elements are written in different files" };
  return { items };
}

/**
 * Unwrap (#491): the wrapper to send (the element at its call site), or why it is disabled. One
 * element; the server checks it is a plain element or the layout primitive and has children.
 */
export function unwrapState(selected: readonly Pick<WrapCandidate, "src" | "usage">[]): { src: string } | { reason: string } {
  const srcs = new Set(selected.map((s) => s.usage ?? s.src));
  if (srcs.size === 0) return { reason: "Select the wrapper to unwrap" };
  if (srcs.size > 1) return { reason: "Select one wrapper to unwrap" };
  return { src: [...srcs][0]! };
}

/** Find and replace text (#402): open the panel that rewrites a word across the app's visible copy. */
export function replaceTextCommand(opts: { enabled: boolean; open: () => void }): Command {
  return {
    id: "replace-text",
    title: "Find and replace text",
    group: "Canvas",
    keywords: "search rename copy wording words everywhere text replace all",
    disabled: !opts.enabled,
    run: opts.open,
  };
}

/** Swap component (#405): replace the selected element with another Library component. */
export function swapCommand(opts: { enabled: boolean; open: () => void }): Command {
  return {
    id: "swap-component",
    title: "Swap component",
    group: "Selection",
    keywords: "replace change component library instead use another button card element tag",
    disabled: !opts.enabled,
    run: opts.open,
  };
}

/** Replace image (#410): point the selected image at another repo asset or an upload. */
/** Export as PNG (#471): the selected element, or the whole screen, at 1x/2x/3x. */
export function exportImageCommands(opts: { enabled: boolean; hasSelection: boolean; open: (target: "selection" | "screen") => void }): Command[] {
  const keywords = "png image screenshot share download copy picture 2x retina export save";
  return [
    {
      id: "export-selection",
      title: "Export selection as PNG",
      group: "Selection",
      keywords,
      disabled: !opts.enabled || !opts.hasSelection,
      ...(opts.enabled && !opts.hasSelection ? { reason: "Select an element" } : {}),
      run: () => opts.open("selection"),
    },
    { id: "export-screen", title: "Export screen as PNG", group: "Canvas", keywords, disabled: !opts.enabled, run: () => opts.open("screen") },
  ];
}

export function replaceImageCommand(opts: { enabled: boolean; open: () => void }): Command {
  return {
    id: "replace-image",
    title: "Replace image",
    group: "Selection",
    keywords: "image picture photo logo icon asset src swap change upload svg png",
    disabled: !opts.enabled,
    run: opts.open,
  };
}

/** Mock overlay (#485): lay a Figma/PNG reference over the live screen. */
export function mockOverlayCommand(opts: { on: boolean; enabled: boolean; toggle: () => void }): Command {
  return {
    id: "mock-overlay",
    title: opts.on ? "Hide the mock overlay" : "Mock overlay: lay a reference image over the screen",
    group: "Canvas",
    keywords: "figma png reference design mock overlay onion opacity difference match pixel compare",
    disabled: !opts.enabled,
    run: opts.toggle,
  };
}

/** Colour contrast matrix (#506): every text/background pair of the colour tokens with its WCAG ratio. */
export function contrastMatrixCommand(opts: { enabled: boolean; open: () => void }): Command {
  return {
    id: "contrast-matrix",
    title: "Colour contrast matrix",
    group: "Canvas",
    keywords: "color colour contrast wcag aa aaa accessibility a11y tokens pairs text background ratio",
    disabled: !opts.enabled,
    run: opts.open,
  };
}
