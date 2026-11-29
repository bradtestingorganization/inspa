/**
 * House rules (#1380, the local half of #253): `inspa/rules.md` in the project's design workspace
 * (#27, `design-workspace.ts`), written by the team in plain Markdown ("Buttons are always <Button>",
 * "Allow `2px` for optical nudges"). Projects from before the workspace keep theirs in
 * `.inspa/rules.md`, which is read when `inspa/rules.md` does not exist.
 *
 * Two readers:
 *  - every edit prompt carries the rules (`describeHouseRules`, used by `agent/prompt.ts`), and
 *  - the Design Check drops findings for values the rules allow (`applyHouseRules`) and hands the
 *    rules to an agent together with its findings (`inspa hook post-edit`).
 *
 * The only syntax the Design Check reads is a list item that starts with "Allow" and names values
 * in backticks: `- Allow `1px` and `2px` for optical nudges.` Everything else is prose for the agent.
 * Reading never writes and never uses the network. A missing or unreadable file means "no house
 * rules", never an error.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "./atomic-write.js";
import { DESIGN_DIR, DESIGN_RULES_FILE } from "./design-workspace.js";

/**
 * Where the house rules have lived so far, relative to the project root, and where the editor
 * still writes them while the project has no `inspa/rules.md`.
 */
export const HOUSE_RULES_FILE = ".inspa/rules.md";
/** The house rules in the design workspace (#27). Read first; when it exists, it is the only rules file read or written. */
export const WORKSPACE_RULES_FILE = `${DESIGN_DIR}/${DESIGN_RULES_FILE}`;

/**
 * The root-relative rules file in effect for `root`: `inspa/rules.md` when it exists (even empty:
 * an emptied file means "no rules", not "fall back"), else `.inspa/rules.md`.
 */
export function houseRulesFile(root: string): string {
  return existsSync(path.join(root, WORKSPACE_RULES_FILE)) ? WORKSPACE_RULES_FILE : HOUSE_RULES_FILE;
}

/** At most this many characters of the rules reach a prompt; the rest is cut with a note. */
export const MAX_HOUSE_RULES_CHARS = 6000;

export interface HouseRules {
  /** Root-relative path the rules were read from (`.inspa/rules.md`). */
  file: string;
  /** The rules as written, trimmed and capped at `MAX_HOUSE_RULES_CHARS`. */
  text: string;
  /** True when the file was longer than the cap. */
  truncated: boolean;
  /** Values the Design Check must not flag, lower-cased, from "- Allow `value`" list items. */
  allow: string[];
}

/** The values named in backticks on list items that start with "Allow" (case-insensitive). */
export function parseAllowedValues(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+allow\b(.*)$/i.exec(raw);
    if (!m) continue;
    for (const v of m[1]!.matchAll(/`([^`]+)`/g)) {
      const value = v[1]!.trim().toLowerCase();
      if (value) out.add(value);
    }
  }
  return [...out];
}

/** Parse the text of a rules file. Returns undefined when it is empty. */
export function parseHouseRules(source: string, file: string = HOUSE_RULES_FILE): HouseRules | undefined {
  const full = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).trim(); // drop a byte-order mark
  if (!full) return undefined;
  const truncated = full.length > MAX_HOUSE_RULES_CHARS;
  return {
    file,
    text: truncated ? full.slice(0, MAX_HOUSE_RULES_CHARS).trimEnd() : full,
    truncated,
    // Allowed values are read from the whole file, so a long file never loses an exception.
    allow: parseAllowedValues(full),
  };
}

/**
 * Read the house rules under `root`: `inspa/rules.md`, or `.inspa/rules.md` when the workspace file
 * does not exist ({@link houseRulesFile}). Undefined when there are none (or the file is empty or unreadable).
 */
export function readHouseRules(root: string): HouseRules | undefined {
  const file = houseRulesFile(root);
  let source: string;
  try {
    source = readFileSync(path.join(root, file), "utf8");
  } catch {
    return undefined;
  }
  return parseHouseRules(source, file);
}

/**
 * Visual only (#239, master doc › PANEL-Actions › P0-3, Decisions › Visual only): inspa's built-in house rule,
 * in every edit prompt unless the project turns it off (`.inspa/controls.json` `visualOnly: false`, see
 * `controls.ts`). What it allows is what `guardrails/visual-only.ts` reads as visual; anything else is flagged
 * "Behaviour change" on the step and in the hand-off.
 */
export const VISUAL_ONLY_RULE: readonly string[] = [
  "Visual only (inspa's built-in house rule for this project): change how things look, not how they work.",
  "- You may change classNames and the class strings in cn() / clsx(), inline styles, CSS and CSS Module files, design tokens, text, and the JSX structure (add, remove, wrap or reorder elements).",
  "- Do not change behaviour: no new or changed hooks, state, event handlers, conditions, data fetching, sorting or filtering, props other than className and style, imports of anything but stylesheets and images, or dependencies in package.json.",
  "- If the request needs a behaviour change, make the visual part only and say in your summary what logic it would also need. Inspa flags any logic change as a \"Behaviour change\" for the reviewing engineer.",
];

/**
 * The house rules block of an edit prompt: the Visual only rule (unless `visualOnly` is false), then
 * the team's own rules. Empty when there are neither. Takes the rules text (`HouseRules.text`), so
 * prompt building stays pure.
 */
export function describeHouseRules(rules: string | undefined, visualOnly = true): string[] {
  const text = rules?.trim();
  const out: string[] = visualOnly ? ["", ...VISUAL_ONLY_RULE] : [];
  if (!text) return out;
  return [
    ...out,
    "",
    `House rules for this project (from ${HOUSE_RULES_FILE}, written by the team). Follow them in this change; where they disagree with the request, say so in your summary:`,
    text,
  ];
}

/**
 * Drop the findings whose value the house rules allow. Rebuilt-component and client-boundary
 * findings name an element, not a value, so they are only dropped by an exact match too
 * (e.g. "Allow `<button>`").
 */
export function applyHouseRules<F extends { value: string }>(findings: readonly F[], rules: Pick<HouseRules, "allow"> | undefined): F[] {
  if (!rules?.allow.length) return [...findings];
  const allow = new Set(rules.allow);
  return findings.filter((f) => !allow.has(f.value.trim().toLowerCase()));
}

/** The longest rules file the editor writes (the prompt still gets the first `MAX_HOUSE_RULES_CHARS`). */
export const MAX_HOUSE_RULES_WRITE = 64_000;

/**
 * Write the house rules under `root` (Ink v8: the House rules dialog) to the file in effect
 * ({@link houseRulesFile}), so what the dialog saves is what the next edit reads. An empty text
 * removes nothing: it writes an empty file, which reads as "no house rules". Throws on a text that
 * is not a string or is too long.
 */
export function writeHouseRules(root: string, text: unknown): HouseRules | undefined {
  if (typeof text !== "string") throw new Error("rules must be text");
  if (text.length > MAX_HOUSE_RULES_WRITE) throw new Error(`rules are too long (at most ${MAX_HOUSE_RULES_WRITE} characters)`);
  const rel = houseRulesFile(root);
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  const body = text.replace(/\r\n/g, "\n").trim();
  writeFileAtomicSync(file, body ? `${body}\n` : "", "utf8");
  return parseHouseRules(body, rel);
}
