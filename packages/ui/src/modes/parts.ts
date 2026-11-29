/**
 * Simple and Pro, part by part (#315; master doc › E14 System, SY-3: "Visibility flags on one set of parts; switching
 * never converts or moves anything"; SH-15, the depth switch).
 *
 * One table of the new shell's parts, by their E02 component IDs, in the order the boards list them. Each row says
 * whether Simple shows the part. Pro shows every part (SY-3's Pro column is "everything"). A row with a dot in its ID
 * is a piece of a part that Simple leaves out while keeping the part ("SH-12.count": the History button stays, its
 * step count goes). Switching depth reads the other column of the same table: the parts, their IDs and their order are
 * the same at both depths, and only `visible` changes (`shellParts`). Nothing is created, converted or moved.
 *
 * The words each part uses at each depth are here too (`SHELL_WORDS`), from the Simple column of each part's board:
 * "Pages" for Screens, "Looks like" for states, Phone, Tablet and Desktop for sizes, "Make it real" for Hand off,
 * "No pages found yet", and "Ready", "Starting", "Something broke", "Paused" for the app's status. Simple's words carry
 * no git words (`gitWordsIn`).
 *
 * Plain data on purpose: `@inspa/editor` cannot import `@inspa/ui`, so the host hands it `shellDepth(depth)`, which
 * carries `show` (this table as a lookup) and `words` (below).
 */
import type { Depth } from "./depth.js";

/** The groups of SY-3's table, in its order, and the board each one is specified on. */
export const SHELL_PART_GROUPS = ["islands", "rail", "frames", "overlay", "inspector", "composer", "runs"] as const;
export type ShellPartGroup = (typeof SHELL_PART_GROUPS)[number];

export const SHELL_PART_BOARDS: Readonly<Record<ShellPartGroup, string>> = {
  islands: "E07",
  rail: "E08",
  frames: "E04",
  overlay: "E06",
  inspector: "E09",
  composer: "E10",
  runs: "E11",
};

interface PartRow {
  readonly id: string;
  readonly group: ShellPartGroup;
  readonly name: string;
  /** Shown in Simple. Pro shows every part. */
  readonly simple: boolean;
}

/**
 * Every part of the new shell, with Simple's column. Where SY-3 is silent about a part and its board's Simple column
 * says "Same" (or has none), Simple shows it.
 */
const PARTS = [
  // Islands (E07). Simple: mark, project, status, History; Share and "Make it real". No session chip, no git words.
  { id: "SH-7", group: "islands", name: "Project island", simple: true },
  { id: "SH-8", group: "islands", name: "inspa menu", simple: true },
  { id: "SH-9", group: "islands", name: "Project popover", simple: true },
  { id: "SH-9.facts", group: "islands", name: "Project facts", simple: false },
  { id: "SH-10", group: "islands", name: "App status", simple: true },
  { id: "SH-10.terminal", group: "islands", name: "Open in terminal", simple: false },
  { id: "SH-11", group: "islands", name: "Session chip", simple: false },
  { id: "SH-12", group: "islands", name: "History button", simple: true },
  { id: "SH-12.count", group: "islands", name: "Step count", simple: false },
  { id: "SH-13", group: "islands", name: "People island", simple: true },
  { id: "SH-14", group: "islands", name: "Presence avatars", simple: true },
  { id: "SH-15", group: "islands", name: "Depth switch", simple: true },
  { id: "SH-16", group: "islands", name: "Share", simple: true },
  { id: "SH-17", group: "islands", name: "Hand off button", simple: true },
  // Rail (E08). Simple: Pages (the Screens panel, named for Simple), Library, Comments. Pro: all five.
  { id: "PN-1", group: "rail", name: "Rail", simple: true },
  { id: "PN-2", group: "rail", name: "Panel frame", simple: true },
  { id: "PN-3", group: "rail", name: "Screens", simple: true },
  { id: "PN-4", group: "rail", name: "Layers", simple: false },
  { id: "PN-5", group: "rail", name: "Library: components", simple: true },
  { id: "PN-6", group: "rail", name: "Library: tokens", simple: true },
  { id: "PN-7", group: "rail", name: "Library: assets", simple: true },
  // Checks hide in Simple; they still fix quietly in the hand-off (E08).
  { id: "PN-8", group: "rail", name: "Checks", simple: false },
  { id: "PN-9", group: "rail", name: "Comments list", simple: true },
  // Frames (E04). Simple: page names; "Looks like" for states; Phone, Tablet, Desktop.
  { id: "FR-1", group: "frames", name: "Frame", simple: true },
  { id: "FR-2", group: "frames", name: "Frame header", simple: true },
  { id: "FR-2.route", group: "frames", name: "Route", simple: false },
  { id: "FR-3", group: "frames", name: "State chip and menu", simple: true },
  { id: "FR-4", group: "frames", name: "State stack", simple: true },
  { id: "FR-5", group: "frames", name: "Size chip", simple: true },
  { id: "FR-5.breakpoints", group: "frames", name: "The app's breakpoints", simple: false },
  { id: "FR-5.custom", group: "frames", name: "Custom size", simple: false },
  { id: "FR-6", group: "frames", name: "Theme chip", simple: true },
  { id: "FR-7", group: "frames", name: "Spread", simple: true },
  { id: "FR-8", group: "frames", name: "Frame status", simple: true },
  { id: "FR-8.trace", group: "frames", name: "Error, file and line", simple: false },
  { id: "FR-9", group: "frames", name: "Draft frame", simple: true },
  { id: "FR-10", group: "frames", name: "Pinned state", simple: true },
  { id: "FR-11", group: "frames", name: "Frame menu", simple: true },
  { id: "FR-11.copy-url", group: "frames", name: "Copy URL", simple: false },
  { id: "FR-11.compare", group: "frames", name: "Compare with main", simple: false },
  // Overlay (E06). Simple: outline and a plain name. Pro: component, file and line; measure, spacing handles.
  { id: "OV-1", group: "overlay", name: "Hover outline", simple: true },
  { id: "OV-2", group: "overlay", name: "Selection box", simple: true },
  { id: "OV-3", group: "overlay", name: "Selection chip", simple: true },
  { id: "OV-3.source", group: "overlay", name: "Component, file and line", simple: false },
  { id: "OV-4", group: "overlay", name: "Multi-selection", simple: true },
  { id: "OV-5", group: "overlay", name: "Measure", simple: false },
  { id: "OV-6", group: "overlay", name: "Spacing handles", simple: false },
  { id: "OV-7", group: "overlay", name: "Resize handles", simple: true },
  { id: "OV-8", group: "overlay", name: "Reorder", simple: true },
  { id: "OV-9", group: "overlay", name: "Text editing", simple: true },
  { id: "OV-10", group: "overlay", name: "Component boundary", simple: true },
  { id: "OV-11", group: "overlay", name: "Lock mark", simple: true },
  { id: "OV-12", group: "overlay", name: "Sketch marks", simple: true },
  { id: "OV-13", group: "overlay", name: "Alignment guides", simple: true },
  { id: "OV-14", group: "overlay", name: "Interact mode", simple: true },
  // Inspector (E09). Simple: colour, type, spacing as swatches and steps; "Just this" or "Everywhere".
  { id: "IN-1", group: "inspector", name: "Inspector frame", simple: true },
  { id: "IN-2", group: "inspector", name: "Header", simple: true },
  { id: "IN-2.source", group: "inspector", name: "Source path and line", simple: false },
  { id: "IN-3", group: "inspector", name: "Scope chip", simple: false },
  { id: "IN-4", group: "inspector", name: "Applies to", simple: true },
  { id: "IN-4.like-this", group: "inspector", name: "Like this", simple: false },
  { id: "IN-5", group: "inspector", name: "Props", simple: false },
  { id: "IN-6", group: "inspector", name: "Layout", simple: true },
  // E09 IN-6, Simple: "Size only". W and H stay; direction, align, justify, wrap, gap, min and max, grid go.
  { id: "IN-6.flow", group: "inspector", name: "Direction, align, justify, wrap, gap, min and max, grid", simple: false },
  { id: "IN-7", group: "inspector", name: "Spacing", simple: true },
  { id: "IN-8", group: "inspector", name: "Type", simple: true },
  { id: "IN-9", group: "inspector", name: "Colour", simple: true },
  { id: "IN-10", group: "inspector", name: "Border, radius, effects", simple: true },
  // E09 IN-10, Simple: "Radius and shadow only". The radius and shadow tokens stay.
  { id: "IN-10.border", group: "inspector", name: "Border width, colour and style", simple: false },
  { id: "IN-10.effects", group: "inspector", name: "Opacity and blur", simple: false },
  { id: "IN-11", group: "inspector", name: "Used on", simple: true },
  { id: "IN-12", group: "inspector", name: "Code tab", simple: false },
  { id: "IN-13", group: "inspector", name: "Field", simple: true },
  { id: "IN-14", group: "inspector", name: "Token picker", simple: true },
  { id: "IN-14.names", group: "inspector", name: "Token names", simple: false },
  { id: "IN-15", group: "inspector", name: "Contexts", simple: true },
  // Composer (E10). Simple: big input, ×3 on, Go; three tools (Select, Sketch, Comment).
  { id: "CM-1", group: "composer", name: "Composer frame", simple: true },
  { id: "CM-2", group: "composer", name: "Tools", simple: true },
  { id: "CM-2.interact", group: "composer", name: "Interact tool", simple: false },
  { id: "CM-2.draft", group: "composer", name: "Draft frame tool", simple: false },
  { id: "CM-3", group: "composer", name: "Input", simple: true },
  { id: "CM-3.shortcut", group: "composer", name: "⌘K hint", simple: false },
  { id: "CM-4", group: "composer", name: "Target chips", simple: true },
  { id: "CM-5", group: "composer", name: "Mentions", simple: false },
  { id: "CM-6", group: "composer", name: "Attachments", simple: true },
  { id: "CM-7", group: "composer", name: "×3", simple: true },
  { id: "CM-8", group: "composer", name: "Agent picker", simple: false },
  { id: "CM-9", group: "composer", name: "Rule chip", simple: false },
  { id: "CM-10", group: "composer", name: "Send", simple: true },
  { id: "CM-11", group: "composer", name: "Suggestions", simple: true },
  // Runs (E11). Simple: "Working…" and "Needs you". Pro: steps, files, costs, the terminal on request.
  { id: "RN-1", group: "runs", name: "Runs pill", simple: true },
  { id: "RN-2", group: "runs", name: "Runs tray", simple: true },
  { id: "RN-2.queue", group: "runs", name: "Queue controls", simple: false },
  { id: "RN-3", group: "runs", name: "Run card", simple: true },
  { id: "RN-3.file", group: "runs", name: "File", simple: false },
  { id: "RN-3.step", group: "runs", name: "Step", simple: false },
  { id: "RN-3.cost", group: "runs", name: "Cost", simple: false },
  // The run's inspector context (E09 IN-15 "Run": "Show terminal in Pro"); SY-3 lists it under Runs.
  { id: "RN-3.terminal", group: "runs", name: "Show terminal", simple: false },
  { id: "RN-4", group: "runs", name: "Canvas hold", simple: true },
  { id: "RN-5", group: "runs", name: "Approval card", simple: true },
  { id: "RN-6", group: "runs", name: "Question card", simple: true },
  { id: "RN-7", group: "runs", name: "Merge card", simple: true },
  { id: "RN-8", group: "runs", name: "Options set", simple: true },
  { id: "RN-9", group: "runs", name: "Landed wash", simple: true },
  { id: "RN-10", group: "runs", name: "Failure card", simple: true },
] as const satisfies readonly PartRow[];

/** A part's E02 component ID ("PN-4"), or a piece of one ("SH-12.count"). */
export type ShellPartId = (typeof PARTS)[number]["id"];

/** One part of the shell at one depth. */
export interface ShellPart {
  id: ShellPartId;
  group: ShellPartGroup;
  /** The part's name on its board (for tests, tooltips in a debug view; not user copy). */
  name: string;
  visible: boolean;
}

/** Every part's ID, in table order. */
export const SHELL_PART_IDS: readonly ShellPartId[] = PARTS.map((p) => p.id);

const visibleAt = (row: PartRow, depth: Depth) => depth === "pro" || row.simple;

/** The shell's parts at `depth`: the same parts, IDs and order at both depths; only `visible` differs. */
export function shellParts(depth: Depth): ShellPart[] {
  return PARTS.map((p) => ({ id: p.id, group: p.group, name: p.name, visible: visibleAt(p, depth) }));
}

/** Which parts `depth` shows, by ID: what the shell reads (`shell.show["PN-4"]`). */
export function shellShow(depth: Depth): Readonly<Record<ShellPartId, boolean>> {
  return Object.fromEntries(PARTS.map((p) => [p.id, visibleAt(p, depth)])) as Record<ShellPartId, boolean>;
}

/** What a project opens in when the person has not picked a depth (SY-3, "Default for"). */
export interface DepthDefaultFacts {
  /** The repo has a component library of its own (the engine found components). */
  componentLibrary: boolean;
  /** A plain HTML/CSS project. */
  htmlCss?: boolean;
  /** Made in inspa just now (no history of its own yet). */
  isNew?: boolean;
  /** A Cloud editor joining from the browser rather than the desktop app. */
  fromBrowser?: boolean;
}

/** SY-3's "Default for" row, as the board words it. */
export const DEPTH_DEFAULT_FOR: Readonly<Record<Depth, readonly string[]>> = {
  simple: ["HTML/CSS projects", "new projects", "Cloud editors joining from the browser"],
  pro: ["Repos with a component library"],
};

/**
 * The depth to open in when the person has not chosen one: Simple for HTML/CSS projects, new projects and Cloud editors
 * joining from the browser; Pro for repos with a component library. The Simple cases win, since each says the person
 * is new to this project's machinery even when the repo has a library. The person's own choice always wins over this.
 */
export function defaultDepth(facts: DepthDefaultFacts): Depth {
  if (facts.fromBrowser || facts.isNew || facts.htmlCss) return "simple";
  return facts.componentLibrary ? "pro" : "simple";
}

/** The app's status as the engine reports it (E07 SH-10). */
export type AppStatus = "running" | "starting" | "reloading" | "broken" | "stopped" | "preview" | "relay-lost";
/** A frame state's kind (E04 FR-3): the fixture's data, empty, loading, or an error. */
export type StateKind = "data" | "empty" | "loading" | "error";
/** A rail panel (E08), by its part ID. */
export type RailPanelId = "PN-3" | "PN-4" | "PN-5" | "PN-8" | "PN-9";

/** A preset frame size (E04 FR-5). */
export interface SizePreset {
  label: "Phone" | "Tablet" | "Desktop";
  width: number;
}

/** The words the shell's parts use at one depth. Simple's come from each board's Simple column. */
export interface ShellWords {
  /** Rail buttons and panel titles (E08). Simple calls Screens "Pages". */
  rail: Readonly<Record<RailPanelId, string>>;
  /** No screens found (E03 SH-6, E08 Screens empty). */
  noScreens: string;
  /** The state chip's menu title (E04 FR-3). */
  states: string;
  /** Each state kind's name (FR-3): Simple's "Normal, Empty, Loading, Problem". */
  stateNames: Readonly<Record<StateKind, string>>;
  /** Preset sizes (FR-5): Phone, Tablet, Desktop. Pro lists the app's breakpoints first (`FR-5.breakpoints`). */
  sizes: readonly SizePreset[];
  /** Spread (FR-7). */
  spread: string;
  /** Pin the app's current state (FR-10). */
  pin: string;
  /** The people island's primary button (SH-17). */
  handOff: string;
  /** The app status chip (SH-10). */
  appStatus: Readonly<Record<AppStatus, string>>;
  /** The runs pill (RN-1): a run working, a run waiting on you. */
  runs: { working: string; needsYou: string };
  /** The Share popover's first item (E07 SH-16). Simple puts "Share a link" first. */
  shareFirst: string;
  /** Used on (E09 IN-11), with `{n}` for the count of screens. */
  usedOn: string;
  /** Applies to (IN-4), in order. Simple has two: "Just this" or "Everywhere". */
  appliesTo: readonly string[];
  /** Spacing in Simple's three steps (IN-7); Pro shows tokens instead. */
  spacingSteps: readonly string[];
  /** Pick an option (RN-8). */
  pick: string;
  /** The composer's send button (CM-10). */
  send: string;
}

/** Phone 390, Tablet 834, Desktop 1440 (E04 FR-5). */
export const SIZE_PRESETS: readonly SizePreset[] = [
  { label: "Phone", width: 390 },
  { label: "Tablet", width: 834 },
  { label: "Desktop", width: 1440 },
];

export const SHELL_WORDS: Readonly<Record<Depth, Readonly<ShellWords>>> = {
  simple: {
    rail: { "PN-3": "Pages", "PN-4": "Layers", "PN-5": "Library", "PN-8": "Checks", "PN-9": "Comments" },
    noScreens: "No pages found yet",
    states: "Looks like",
    stateNames: { data: "Normal", empty: "Empty", loading: "Loading", error: "Problem" },
    sizes: SIZE_PRESETS,
    spread: "Show all looks",
    pin: "Save this view",
    handOff: "Make it real",
    // SH-10's Simple column has four words for seven states: a reload or a preview is still ready to use, and a
    // lost relay pauses sharing until it comes back.
    appStatus: {
      running: "Ready",
      starting: "Starting",
      reloading: "Ready",
      broken: "Something broke",
      stopped: "Paused",
      preview: "Ready",
      "relay-lost": "Paused",
    },
    runs: { working: "Working…", needsYou: "Needs you" },
    shareFirst: "Share a link",
    usedOn: "Changes {n} pages",
    appliesTo: ["Just this", "Everywhere"],
    spacingSteps: ["Tight", "Normal", "Roomy"],
    pick: "Pick this one",
    send: "Go",
  },
  pro: {
    rail: { "PN-3": "Screens", "PN-4": "Layers", "PN-5": "Library", "PN-8": "Checks", "PN-9": "Comments" },
    noScreens: "No screens yet",
    states: "States",
    stateNames: { data: "Data", empty: "Empty", loading: "Loading", error: "Error" },
    sizes: SIZE_PRESETS,
    spread: "Spread states",
    pin: "Pin the app's current state",
    handOff: "Hand off",
    appStatus: {
      running: "Running",
      starting: "Starting",
      reloading: "Reloading",
      broken: "Build broken",
      stopped: "Stopped",
      preview: "Preview",
      "relay-lost": "Relay lost · reconnecting",
    },
    runs: { working: "running", needsYou: "needs you" },
    shareFirst: "Add people by email",
    usedOn: "Used on {n} screens",
    appliesTo: ["This one", "Like this", "Component"],
    spacingSteps: [],
    pick: "Pick",
    send: "Send",
  },
};

/** Every string in `words`, flattened (for the git-word guard and tests). */
export function wordsIn(words: ShellWords): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(words);
  return out;
}
