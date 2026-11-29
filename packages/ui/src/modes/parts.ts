/**
 * Draft files and repo files, part by part (#565; master doc › Decisions › "Files, not modes", 29 Nov; E14 System,
 * SY-3: "Visibility flags on one set of parts; linking a draft to a repo never converts or moves anything").
 *
 * One table of the new shell's parts, by their E02 component IDs, in the order the boards list them. Each row says the
 * first file depth that shows it (`at`): "draft" (every file), "repo" (a file with a repo behind it: SY-3's right
 * column) or "code" (a repo file with "I ship code" on: git words, pull requests, push, the terminal). A row with a dot
 * in its ID is a piece of a part ("SH-12.count": the History button is in every file, its step count only in a repo
 * file). Linking a draft to a repo reads a further column of the same table: the parts, their IDs and their order are
 * the same at every depth, and only `visible` changes (`shellParts`). Nothing is created, converted or moved.
 *
 * The words each part uses at each depth are here too (`SHELL_WORDS`): a draft's come from each board's draft (once
 * Simple) column: "Pages" for Screens, "Looks like" for states, Phone, Tablet and Desktop, "Make it real", "No pages
 * found yet", "Checked" and "Needs a look". A repo file says "Send to dev"; "I ship code" says "Open pull request".
 * Only the "I ship code" words may carry git words (`gitWordsIn`).
 *
 * Plain data on purpose: `@inspa/editor` cannot import `@inspa/ui`, so the host hands it `shellDepth(depth)`, which
 * carries `show` (this table as a lookup) and `words` (below).
 */
import type { FileDepth } from "./fileDepth.js";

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

/** Where a part starts showing. */
type PartAt = "draft" | "repo" | "code";

interface PartRow {
  readonly id: string;
  readonly group: ShellPartGroup;
  readonly name: string;
  /** The first file depth that shows it: every file ("draft"), a repo file ("repo"), or "I ship code" ("code"). */
  readonly at: PartAt;
}

/**
 * Every part of the new shell, with the depth it starts at. Where SY-3 is silent about a part and its board's draft
 * (once Simple) column says "Same" (or has none), a draft shows it. Layers are in every file (29 Nov: designers
 * expect layers in every file); the terminal and anything that names git are "I ship code" only.
 */
const PARTS = [
  // Islands (E07). Simple: mark, project, status, History; Share and "Make it real". No session chip, no git words.
  { id: "SH-7", group: "islands", name: "Project island", at: "draft" },
  { id: "SH-8", group: "islands", name: "inspa menu", at: "draft" },
  { id: "SH-9", group: "islands", name: "Project popover", at: "draft" },
  { id: "SH-9.facts", group: "islands", name: "Project facts", at: "repo" },
  { id: "SH-10", group: "islands", name: "App status", at: "repo" },
  { id: "SH-10.terminal", group: "islands", name: "Open in terminal", at: "code" },
  { id: "SH-11", group: "islands", name: "Session chip", at: "repo" },
  { id: "SH-12", group: "islands", name: "History button", at: "draft" },
  { id: "SH-12.count", group: "islands", name: "Step count", at: "repo" },
  { id: "SH-13", group: "islands", name: "People island", at: "draft" },
  { id: "SH-14", group: "islands", name: "Presence avatars", at: "draft" },
  { id: "SH-16", group: "islands", name: "Share", at: "draft" },
  // SH-17: "Make it real" in a draft, "Send to dev" in a repo file, "Open pull request" with "I ship code".
  { id: "SH-17", group: "islands", name: "Primary action", at: "draft" },
  { id: "SH-17.push", group: "islands", name: "Push", at: "code" },
  // Rail (E08). Simple: Pages (the Screens panel, named for Simple), Library, Comments. Pro: all five.
  { id: "PN-1", group: "rail", name: "Rail", at: "draft" },
  { id: "PN-2", group: "rail", name: "Panel frame", at: "draft" },
  { id: "PN-3", group: "rail", name: "Screens", at: "draft" },
  { id: "PN-4", group: "rail", name: "Layers", at: "draft" },
  { id: "PN-5", group: "rail", name: "Library: components", at: "draft" },
  { id: "PN-6", group: "rail", name: "Library: tokens", at: "draft" },
  { id: "PN-7", group: "rail", name: "Library: assets", at: "draft" },
  // Checks hide in Simple; they still fix quietly in the hand-off (E08).
  { id: "PN-8", group: "rail", name: "Checks", at: "repo" },
  { id: "PN-9", group: "rail", name: "Comments list", at: "draft" },
  { id: "PN-10", group: "rail", name: "Decisions", at: "draft" },
  // Frames (E04). Simple: page names; "Looks like" for states; Phone, Tablet, Desktop.
  { id: "FR-1", group: "frames", name: "Frame", at: "draft" },
  { id: "FR-2", group: "frames", name: "Frame header", at: "draft" },
  { id: "FR-2.route", group: "frames", name: "Route", at: "repo" },
  { id: "FR-3", group: "frames", name: "State chip and menu", at: "draft" },
  { id: "FR-4", group: "frames", name: "State stack", at: "draft" },
  { id: "FR-5", group: "frames", name: "Size chip", at: "draft" },
  { id: "FR-5.breakpoints", group: "frames", name: "The app's breakpoints", at: "repo" },
  { id: "FR-5.custom", group: "frames", name: "Custom size", at: "repo" },
  { id: "FR-6", group: "frames", name: "Theme chip", at: "draft" },
  { id: "FR-7", group: "frames", name: "Spread", at: "draft" },
  { id: "FR-8", group: "frames", name: "Frame status", at: "draft" },
  { id: "FR-8.trace", group: "frames", name: "Error, file and line", at: "repo" },
  { id: "FR-9", group: "frames", name: "Draft frame", at: "draft" },
  { id: "FR-10", group: "frames", name: "Pinned state", at: "draft" },
  { id: "FR-11", group: "frames", name: "Frame menu", at: "draft" },
  { id: "FR-11.copy-url", group: "frames", name: "Copy URL", at: "repo" },
  { id: "FR-11.compare", group: "frames", name: "Compare with main", at: "code" },
  // Overlay (E06). Simple: outline and a plain name. Pro: component, file and line; measure, spacing handles.
  { id: "OV-1", group: "overlay", name: "Hover outline", at: "draft" },
  { id: "OV-2", group: "overlay", name: "Selection box", at: "draft" },
  { id: "OV-3", group: "overlay", name: "Selection chip", at: "draft" },
  { id: "OV-3.source", group: "overlay", name: "Component, file and line", at: "repo" },
  { id: "OV-4", group: "overlay", name: "Multi-selection", at: "draft" },
  { id: "OV-5", group: "overlay", name: "Measure", at: "repo" },
  { id: "OV-6", group: "overlay", name: "Spacing handles", at: "repo" },
  { id: "OV-7", group: "overlay", name: "Resize handles", at: "draft" },
  { id: "OV-8", group: "overlay", name: "Reorder", at: "draft" },
  { id: "OV-9", group: "overlay", name: "Text editing", at: "draft" },
  { id: "OV-10", group: "overlay", name: "Component boundary", at: "draft" },
  { id: "OV-11", group: "overlay", name: "Lock mark", at: "draft" },
  { id: "OV-12", group: "overlay", name: "Sketch marks", at: "draft" },
  { id: "OV-13", group: "overlay", name: "Alignment guides", at: "draft" },
  { id: "OV-14", group: "overlay", name: "Interact mode", at: "draft" },
  // Inspector (E09). Simple: colour, type, spacing as swatches and steps; "Just this" or "Everywhere".
  { id: "IN-1", group: "inspector", name: "Inspector frame", at: "draft" },
  { id: "IN-2", group: "inspector", name: "Header", at: "draft" },
  { id: "IN-2.source", group: "inspector", name: "Source path and line", at: "repo" },
  { id: "IN-3", group: "inspector", name: "Scope chip", at: "repo" },
  { id: "IN-4", group: "inspector", name: "Applies to", at: "draft" },
  { id: "IN-4.like-this", group: "inspector", name: "Like this", at: "repo" },
  { id: "IN-5", group: "inspector", name: "Props", at: "repo" },
  { id: "IN-6", group: "inspector", name: "Layout", at: "draft" },
  // E09 IN-6, Simple: "Size only". W and H stay; direction, align, justify, wrap, gap, min and max, grid go.
  { id: "IN-6.flow", group: "inspector", name: "Direction, align, justify, wrap, gap, min and max, grid", at: "repo" },
  { id: "IN-7", group: "inspector", name: "Spacing", at: "draft" },
  { id: "IN-8", group: "inspector", name: "Type", at: "draft" },
  { id: "IN-9", group: "inspector", name: "Colour", at: "draft" },
  { id: "IN-10", group: "inspector", name: "Border, radius, effects", at: "draft" },
  // E09 IN-10, Simple: "Radius and shadow only". The radius and shadow tokens stay.
  { id: "IN-10.border", group: "inspector", name: "Border width, colour and style", at: "repo" },
  { id: "IN-10.effects", group: "inspector", name: "Opacity and blur", at: "repo" },
  { id: "IN-11", group: "inspector", name: "Used on", at: "draft" },
  { id: "IN-12", group: "inspector", name: "Code tab", at: "repo" },
  { id: "IN-13", group: "inspector", name: "Field", at: "draft" },
  { id: "IN-14", group: "inspector", name: "Token picker", at: "draft" },
  { id: "IN-14.names", group: "inspector", name: "Token names", at: "repo" },
  { id: "IN-15", group: "inspector", name: "Contexts", at: "draft" },
  // Composer (E10). Simple: big input, ×3 on, Go; three tools (Select, Sketch, Comment).
  { id: "CM-1", group: "composer", name: "Composer frame", at: "draft" },
  { id: "CM-2", group: "composer", name: "Tools", at: "draft" },
  { id: "CM-2.interact", group: "composer", name: "Interact tool", at: "repo" },
  { id: "CM-2.draft", group: "composer", name: "Draft frame tool", at: "repo" },
  { id: "CM-3", group: "composer", name: "Input", at: "draft" },
  { id: "CM-3.shortcut", group: "composer", name: "⌘K hint", at: "repo" },
  { id: "CM-4", group: "composer", name: "Target chips", at: "draft" },
  { id: "CM-5", group: "composer", name: "Mentions", at: "repo" },
  { id: "CM-6", group: "composer", name: "Attachments", at: "draft" },
  { id: "CM-7", group: "composer", name: "×3", at: "draft" },
  { id: "CM-8", group: "composer", name: "Agent picker", at: "repo" },
  { id: "CM-9", group: "composer", name: "Rule chip", at: "repo" },
  { id: "CM-10", group: "composer", name: "Send", at: "draft" },
  { id: "CM-11", group: "composer", name: "Suggestions", at: "draft" },
  // Runs (E11). Simple: "Working…" and "Needs you". Pro: steps, files, costs, the terminal on request.
  { id: "RN-1", group: "runs", name: "Runs pill", at: "draft" },
  { id: "RN-2", group: "runs", name: "Runs tray", at: "draft" },
  { id: "RN-2.queue", group: "runs", name: "Queue controls", at: "repo" },
  { id: "RN-3", group: "runs", name: "Run card", at: "draft" },
  { id: "RN-3.file", group: "runs", name: "File", at: "repo" },
  { id: "RN-3.step", group: "runs", name: "Step", at: "repo" },
  { id: "RN-3.cost", group: "runs", name: "Cost", at: "repo" },
  // The run's inspector context (E09 IN-15 "Run": "Show terminal in Pro"); SY-3 lists it under Runs.
  { id: "RN-3.terminal", group: "runs", name: "Show terminal", at: "code" },
  { id: "RN-4", group: "runs", name: "Canvas hold", at: "draft" },
  { id: "RN-5", group: "runs", name: "Approval card", at: "draft" },
  { id: "RN-6", group: "runs", name: "Question card", at: "draft" },
  // E11 calls it the merge card; every file has it (two runs changed the same thing), so it is named without git.
  { id: "RN-7", group: "runs", name: "Overlap card", at: "draft" },
  { id: "RN-8", group: "runs", name: "Options set", at: "draft" },
  { id: "RN-9", group: "runs", name: "Landed wash", at: "draft" },
  { id: "RN-10", group: "runs", name: "Failure card", at: "draft" },
  // E15: every file's runs are checked; a draft says "Checked" or "Needs a look", a repo file shows the score.
  { id: "RN-11", group: "runs", name: "Check pass", at: "draft" },
  { id: "RN-11.findings", group: "runs", name: "Check-pass findings and retry", at: "repo" },
  { id: "RN-12", group: "runs", name: "On-system score", at: "repo" },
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

const RANK: Readonly<Record<FileDepth, number>> = { draft: 0, repo: 1, "repo+code": 2 };
const AT_RANK: Readonly<Record<PartAt, number>> = { draft: 0, repo: 1, code: 2 };
const visibleAt = (row: PartRow, depth: FileDepth) => RANK[depth] >= AT_RANK[row.at];

/** The shell's parts at `depth`: the same parts, IDs and order at every depth; only `visible` differs. */
export function shellParts(depth: FileDepth): ShellPart[] {
  return PARTS.map((p) => ({ id: p.id, group: p.group, name: p.name, visible: visibleAt(p, depth) }));
}

/** Which parts `depth` shows, by ID: what the shell reads (`shell.show["PN-4"]`). */
export function shellShow(depth: FileDepth): Readonly<Record<ShellPartId, boolean>> {
  return Object.fromEntries(PARTS.map((p) => [p.id, visibleAt(p, depth)])) as Record<ShellPartId, boolean>;
}

/** SY-3's "Applies to" row, as the board words it. */
export const DEPTH_APPLIES_TO: Readonly<Record<"draft" | "repo", readonly string[]>> = {
  draft: ["Blank drafts", "prompts", "explore projects", "imports with no repo yet", "HTML/CSS folders with no repo"],
  repo: ["Anything opened from a repo or linked to one"],
};

/** The app's status as the engine reports it (E07 SH-10). */
export type AppStatus = "running" | "starting" | "reloading" | "broken" | "stopped" | "preview" | "relay-lost";
/** A frame state's kind (E04 FR-3): the fixture's data, empty, loading, or an error. */
export type StateKind = "data" | "empty" | "loading" | "error";
/** A rail panel (E08), by its part ID. */
export type RailPanelId = "PN-3" | "PN-4" | "PN-5" | "PN-8" | "PN-9" | "PN-10";

/** A preset frame size (E04 FR-5). */
export interface SizePreset {
  label: "Phone" | "Tablet" | "Desktop";
  width: number;
}

/** The words the shell's parts use at one depth. A draft's come from each board's draft (once Simple) column. */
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
  /** The people island's primary button (SH-17): Make it real, Send to dev, or Open pull request. */
  handOff: string;
  /** What a checked run says (E15 RN-11): a draft has no score, only these two. */
  checked: { passed: string; needsLook: string };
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

const DRAFT_WORDS: Readonly<ShellWords> = {
  rail: { "PN-3": "Pages", "PN-4": "Layers", "PN-5": "Library", "PN-8": "Checks", "PN-9": "Comments", "PN-10": "Decisions" },
  noScreens: "No pages found yet",
  states: "Looks like",
  stateNames: { data: "Normal", empty: "Empty", loading: "Loading", error: "Problem" },
  sizes: SIZE_PRESETS,
  spread: "Show all looks",
  pin: "Save this view",
  handOff: "Make it real",
  checked: { passed: "Checked", needsLook: "Needs a look" },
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
};

const REPO_WORDS: Readonly<ShellWords> = {
  rail: { "PN-3": "Screens", "PN-4": "Layers", "PN-5": "Library", "PN-8": "Checks", "PN-9": "Comments", "PN-10": "Decisions" },
  noScreens: "No screens yet",
  states: "States",
  stateNames: { data: "Data", empty: "Empty", loading: "Loading", error: "Error" },
  sizes: SIZE_PRESETS,
  spread: "Spread states",
  pin: "Pin the app's current state",
  handOff: "Send to dev",
  checked: { passed: "Checked", needsLook: "Needs a look" },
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
};

/** The words at each file depth. "I ship code" only renames the primary action: Open pull request (Push sits beside it). */
export const SHELL_WORDS: Readonly<Record<FileDepth, Readonly<ShellWords>>> = {
  draft: DRAFT_WORDS,
  repo: REPO_WORDS,
  "repo+code": { ...REPO_WORDS, handOff: "Open pull request" },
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
