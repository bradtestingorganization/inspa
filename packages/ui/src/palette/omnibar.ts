/**
 * The omnibar's model (#1357, ui-revamp §11.1 to §11.3). Pure: what it acts on (the chips), how
 * the typed text is read (the prefixes) and which rows it lists, with the one it highlights.
 * `CommandPalette.tsx` draws it; the resting bar, tickets and the wheel build on the same types.
 *
 * It never guesses (§11.3): there is no classifier here. Enter runs the highlighted row, and the
 * highlighted row is the best matching command or Find result, or "Ask the agent" when nothing
 * matches. Tab always asks.
 */
import { type Command, rankCommands } from "../commands.js";

/** The three levels (ui-revamp §10): the whole piece of work, one screen, one element. */
export type OmnibarLevel = "session" | "screen" | "element";

/** One part of what the omnibar acts on: a part of the top bar's breadcrumb (§10.1). */
export interface OmnibarChip {
  level: OmnibarLevel;
  /** The session's name, the screen's route, or the element (`<InvoiceTable>`, `3 elements`). */
  label: string;
  /** For an element: where it is written, `InvoiceTable.tsx:12`. */
  detail?: string;
}

/** Ask the agent: the text as typed, the level of the last chip left, and how many options (1 = one change). */
export interface OmnibarAsk {
  text: string;
  level: OmnibarLevel;
  options: number;
}

/** Create a ticket: the level of the last chip left, and the typed text as its title to start from. */
export interface OmnibarTicket {
  text: string;
  level: OmnibarLevel;
}

/**
 * The chips for a breadcrumb, widest first. `screen` is absent on the canvas home with no screen
 * selected, `element` with nothing selected: opening takes the current level (§11.2).
 */
export function targetChips(crumb: { session: string; screen?: string | undefined; element?: string | undefined; elementDetail?: string | undefined }): OmnibarChip[] {
  const chips: OmnibarChip[] = [{ level: "session", label: crumb.session }];
  if (crumb.screen === undefined) return chips;
  chips.push({ level: "screen", label: crumb.screen });
  if (crumb.element !== undefined) chips.push({ level: "element", label: crumb.element, ...(crumb.elementDetail ? { detail: crumb.elementDetail } : {}) });
  return chips;
}

/** The level the omnibar acts on: the last chip's, or the session with no chips. */
export function levelOf(chips: readonly OmnibarChip[]): OmnibarLevel {
  return chips[chips.length - 1]?.level ?? "session";
}

/** The input's placeholder follows the level (§11.2). */
export function placeholderFor(chips: readonly OmnibarChip[]): string {
  const last = chips[chips.length - 1];
  if (last?.level === "element") return "Describe the change";
  if (last?.level === "screen") return `Describe a change to ${last.label}`;
  return "Describe a new screen, or a change to every screen";
}

/** What a prefix narrows the list to (§11.3). `all` = no prefix. */
export type OmnibarMode = "all" | "commands" | "system" | "tickets";

/** The prefixes, as data. `#` (#1359, §11.5) lists the open issues: Enter starts a session from one. */
export const PREFIXES: ReadonlyArray<{ prefix: string; mode: Exclude<OmnibarMode, "all">; label: string }> = [
  { prefix: ">", mode: "commands", label: "Commands" },
  { prefix: "@", mode: "system", label: "Components and tokens" },
  { prefix: "#", mode: "tickets", label: "Open issues" },
];

/** The typed text split into its prefix (if any) and the words to match. */
export function parseQuery(raw: string): { mode: OmnibarMode; text: string } {
  const typed = raw.trimStart();
  const hit = PREFIXES.find((p) => typed.startsWith(p.prefix));
  return hit ? { mode: hit.mode, text: typed.slice(hit.prefix.length).trim() } : { mode: "all", text: raw.trim() };
}

export type OmnibarSection = "recent" | "commands" | "find";

export const SECTION_LABELS: Record<OmnibarSection, string> = { recent: "Recent", commands: "Commands", find: "Find" };
/** The heading over the rows a prefix narrows the list to, when it isn't the section's own. */
export const MODE_HEADS: Partial<Record<OmnibarMode, string>> = { tickets: "Open issues" };

export type OmnibarRow =
  /** Row 1, always: Ask the agent. */
  | { type: "ask"; id: "ask" }
  /** Row 2, always: Create a ticket from this selection. */
  | { type: "ticket"; id: "ticket" }
  /** A recent prompt: picking it puts it back in the input. */
  | { type: "prompt"; id: string; section: "recent"; text: string }
  | { type: "command"; id: string; section: OmnibarSection; command: Command };

/** The two rows that are always first, in this order. */
export const FIXED_ROWS: readonly OmnibarRow[] = [
  { type: "ask", id: "ask" },
  { type: "ticket", id: "ticket" },
];

/** Most recent prompts listed, and most Find rows for one query. */
export const MAX_RECENT = 5;
export const MAX_FIND = 12;
/** Most Find rows listed for a bare `@`, before anything is typed after it. */
export const MAX_BROWSE = 50;

/**
 * A fuzzy hit this weak is noise next to free text ("make it red" spelled out of scattered
 * letters of a long title), so it is not listed and can't take Enter from "Ask the agent".
 * A hit on the words themselves always scores far above it.
 */
export function minScore(text: string): number {
  return 4 * text.replace(/\s/g, "").length;
}

const row = (section: OmnibarSection) => (command: Command): OmnibarRow => ({ type: "command", id: command.id, section, command });

export interface OmnibarList {
  rows: OmnibarRow[];
  /** The highlighted row: what Enter runs. */
  active: number;
}

/**
 * The rows for the typed text: the two fixed rows, then Commands, then Find; with an empty input,
 * the recent prompts and recipes lead and Find (which needs something to look for) is left out.
 * `recent` is newest first.
 */
export function omnibarList(input: { commands: readonly Command[]; query: string; recent?: readonly string[] }): OmnibarList {
  const { mode, text } = parseQuery(input.query);
  const plain = mode === "system" || mode === "tickets" ? [] : input.commands.filter((c) => c.section !== "find");
  // Issues (`kind: "ticket"`) are listed after `#` only: they are not places in the app.
  const inMode = (c: Command) => (mode === "tickets" ? c.kind === "ticket" : c.kind !== "ticket" && (mode === "all" || c.kind === "component" || c.kind === "token"));
  const places = mode === "commands" ? [] : input.commands.filter((c) => c.section === "find" && inMode(c));
  const rows: OmnibarRow[] = [...FIXED_ROWS];

  if (!text) {
    if (mode === "all") {
      const prompts = (input.recent ?? []).filter((p, i, all) => p.trim() && all.indexOf(p) === i).slice(0, MAX_RECENT);
      rows.push(...prompts.map((p, i): OmnibarRow => ({ type: "prompt", id: `recent-${i}`, section: "recent", text: p })));
      rows.push(...plain.filter((c) => c.section === "recent").map(row("recent")));
      rows.push(...plain.filter((c) => c.section !== "recent").map(row("commands")));
    } else {
      // A bare prefix browses: every command after `>`, the first components and tokens after `@`, the open issues after `#`.
      rows.push(...plain.map(row("commands")), ...places.slice(0, MAX_BROWSE).map(row("find")));
    }
    return { rows, active: rows.length > FIXED_ROWS.length ? FIXED_ROWS.length : 0 };
  }

  const floor = minScore(text);
  const commands = rankCommands(plain, text).filter((m) => m.score >= floor);
  const found = rankCommands(places, text)
    .filter((m) => m.score >= floor)
    .slice(0, MAX_FIND);
  rows.push(...commands.map((m) => row("commands")(m.command)), ...found.map((m) => row("find")(m.command)));
  // Best first within each list, so the best row overall leads one of them. A tie goes to the command.
  const best = found[0] && (!commands[0] || found[0].score > commands[0].score) ? FIXED_ROWS.length + commands.length : FIXED_ROWS.length;
  return { rows, active: commands.length || found.length ? best : 0 };
}
