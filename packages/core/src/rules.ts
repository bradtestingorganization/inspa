/**
 * House rules (#1380, the local half of #253): `.inspa/rules.md` in the project, written by the
 * team in plain Markdown ("Buttons are always <Button>", "Allow `2px` for optical nudges").
 *
 * Two readers:
 *  - every edit prompt carries the rules (`describeHouseRules`, used by `agent/prompt.ts`), and
 *  - the Design Check drops findings for values the rules allow (`applyHouseRules`) and hands the
 *    rules to an agent together with its findings (`inspa hook post-edit`).
 *
 * The only syntax the Design Check reads is a list item that starts with "Allow" and names values
 * in backticks: `- Allow `1px` and `2px` for optical nudges.` Everything else is prose for the agent.
 * No fs writes, no network. A missing or unreadable file means "no house rules", never an error.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Where the house rules live, relative to the project root. */
export const HOUSE_RULES_FILE = ".inspa/rules.md";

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

/** Read `.inspa/rules.md` under `root`. Undefined when there is none (or it is empty or unreadable). */
export function readHouseRules(root: string): HouseRules | undefined {
  let source: string;
  try {
    source = readFileSync(path.join(root, HOUSE_RULES_FILE), "utf8");
  } catch {
    return undefined;
  }
  return parseHouseRules(source);
}

/**
 * The house rules block of an edit prompt. Empty when there are no rules. Takes the rules text
 * (`HouseRules.text`), so prompt building stays pure.
 */
export function describeHouseRules(rules: string | undefined): string[] {
  const text = rules?.trim();
  if (!text) return [];
  return [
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
 * Write `.inspa/rules.md` under `root` (Ink v8: the House rules dialog). An empty text removes nothing: it writes an
 * empty file, which reads as "no house rules". Throws on a text that is not a string or is too long.
 */
export function writeHouseRules(root: string, text: unknown): HouseRules | undefined {
  if (typeof text !== "string") throw new Error("rules must be text");
  if (text.length > MAX_HOUSE_RULES_WRITE) throw new Error(`rules are too long (at most ${MAX_HOUSE_RULES_WRITE} characters)`);
  const file = path.join(root, HOUSE_RULES_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  const body = text.replace(/\r\n/g, "\n").trim();
  writeFileSync(file, body ? `${body}\n` : "", "utf8");
  return parseHouseRules(body);
}
