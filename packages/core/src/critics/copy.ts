/**
 * Copy critic (#455, master doc › E15 › SY-8 Critic: "a copy checker that reads `inspa/style.md`, like Stripe's
 * Dante"): flags UI strings the step added that break the project's writing rules. No `inspa/style.md` (or one with no
 * rule it can read) → no findings.
 *
 * The rules it reads from `inspa/style.md` (one per line, list markers optional; everything else is prose for people):
 *  - **Banned phrases**: a line with "never", "don't", "do not" or "avoid" naming phrases in double quotes or
 *    backticks: `- Never say "click here"; say what happens.` Several phrases on one line each count; quoted words
 *    after the first `;`, `:`, dash, or "use"/"instead"/"prefer"/"say" that follows a quote are the alternative,
 *    not banned. "Avoid" is advice, the others are blocking.
 *  - **Casing**: "sentence case" or "title case", for one kind of element when the line names it (buttons, headings or
 *    titles, labels, links), else for every string: `- Buttons use sentence case.` Advice, unless the line says
 *    "always" or "must" (then blocking). A casing line that also says never/don't/avoid is skipped as ambiguous.
 *
 * The strings it reads are the JSX/HTML text and the `aria-label`, `title`, `placeholder`, `alt` and `label`
 * attribute values on lines the step added, in markup files (not tests).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import type { Critic, CriticFinding, CriticInput, CriticSeverity } from "@inspa/protocol";
import { DESIGN_DIR } from "../design-workspace.js";
import { addedLineSets, MARKUP_FILE, TEST_FILE } from "./jsx-scan.js";

export const COPY_CRITIC_ID = "copy";

/** The project's writing rules, root-relative. Part of the committed design workspace (`inspa/`). */
export const STYLE_GUIDE_FILE = `${DESIGN_DIR}/style.md`;
/** At most this much of the style guide is read. */
const MAX_STYLE_GUIDE_CHARS = 64_000;

/** The text of `inspa/style.md` under `root`, or undefined when there is none (never throws, never writes). */
export function readStyleGuide(root: string): string | undefined {
  try {
    return readFileSync(path.join(root, STYLE_GUIDE_FILE), "utf8").slice(0, MAX_STYLE_GUIDE_CHARS);
  } catch {
    return undefined;
  }
}

export type CopyScope = "button" | "heading" | "label" | "link";

export type StyleRule =
  | { kind: "banned"; phrases: string[]; severity: CriticSeverity; text: string; line: number }
  | { kind: "case"; casing: "sentence" | "title"; scope?: CopyScope; severity: CriticSeverity; text: string; line: number };

const QUOTED = /"([^"\n]+)"|“([^”\n]+)”|`([^`\n]+)`/g;
const BAN = /\b(never|don't|don’t|do not|avoid)\b/i;
/** After the first quoted phrase, these start the alternative ("use 'select' instead"). */
const ALTERNATIVE = /[;:—–]|\s-\s|\b(?:use|instead|prefer|say|write|try)\b/i;
const SCOPES: Array<[RegExp, CopyScope]> = [
  [/\bbuttons?\b/i, "button"],
  [/\b(headings?|titles?|headers?)\b/i, "heading"],
  [/\blabels?\b/i, "label"],
  [/\blinks?\b/i, "link"],
];

/** The rules a style guide states that the copy critic can check, in file order. */
export function parseStyleGuide(text: string): StyleRule[] {
  const rules: StyleRule[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (!line || line.startsWith("#")) return;
    const ban = BAN.exec(line);
    if (ban) {
      const body = line.slice(ban.index + ban[0].length);
      const first = body.search(/["“`]/);
      if (first !== -1) {
        const firstQuote = new RegExp(QUOTED.source).exec(body.slice(first));
        const afterFirst = first + (firstQuote?.[0].length ?? 1);
        const alt = body.slice(afterFirst).search(ALTERNATIVE);
        const banned = alt === -1 ? body : body.slice(0, afterFirst + alt);
        const phrases = [...banned.matchAll(QUOTED)].map((m) => (m[1] ?? m[2] ?? m[3])!.trim()).filter(Boolean);
        if (phrases.length) {
          rules.push({ kind: "banned", phrases, severity: /^avoid$/i.test(ban[1]!) ? "advice" : "blocking", text: line, line: i + 1 });
        }
      }
    }
    // "Never use title case" names what not to do, not the casing to use: too ambiguous to check.
    const casing = ban ? null : /\b(sentence|title)[- ]case\b/i.exec(line);
    if (casing) {
      // The scope is named outside the casing words ("title" in "title case" is not a heading).
      const rest = line.replace(casing[0], " ");
      const scope = SCOPES.find(([re]) => re.test(rest))?.[1];
      rules.push({
        kind: "case",
        casing: casing[1]!.toLowerCase() as "sentence" | "title",
        ...(scope ? { scope } : {}),
        severity: /\b(always|must)\b/i.test(line) ? "blocking" : "advice",
        text: line,
        line: i + 1,
      });
    }
  });
  return rules;
}

/** A UI string on a changed line, with the tag it belongs to when the line shows it. */
export interface UiString {
  text: string;
  file: string;
  line: number;
  tag?: string;
  /** Attribute it came from (`aria-label`), absent for element text. */
  attr?: string;
}

const UI_ATTR = /(?<![\w-])(aria-label|title|placeholder|alt|label)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*"([^"]*)"\s*\}|\{\s*'([^']*)'\s*\})/g;
const OPEN_TAG = /<(\/?)([A-Za-z][\w.]*)/g;

/** The tag of the last opening tag before `offset` on the line (undefined after a closing tag). */
function tagBefore(line: string, offset: number): string | undefined {
  let tag: string | undefined;
  for (const m of line.slice(0, offset).matchAll(OPEN_TAG)) tag = m[1] ? undefined : m[2];
  return tag;
}

function hasLetters(s: string): boolean {
  return /\p{L}/u.test(s);
}

/** The UI strings on one source line. `prevEndsTag`: the line before ends with `>`, so a bare text line is a child. */
export function uiStringsOnLine(line: string, file: string, n: number, prevEndsTag: boolean): UiString[] {
  const out: UiString[] = [];
  for (const m of line.matchAll(UI_ATTR)) {
    const text = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim();
    const tag = tagBefore(line, m.index);
    if (hasLetters(text)) out.push({ text, file, line: n, attr: m[1]!, ...(tag ? { tag } : {}) });
  }
  // Element text: between a tag's `>` (not an arrow `=>` or a comparison `a > b`) and the next `<`, expressions removed.
  for (const m of line.matchAll(/(?<![=\s])>([^<>]*)(?=<|$)/g)) {
    const text = m[1]!
      .replace(/\{[^{}]*\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!hasLetters(text) || /[{};=]|\)\s*$/.test(text)) continue;
    const tag = tagBefore(line, m.index + 1);
    out.push({ text, file, line: n, ...(tag ? { tag } : {}) });
  }
  // A line that is only text, inside an element opened on the line before.
  const bare = line.trim();
  if (prevEndsTag && bare && !/[<>{}();=]/.test(bare) && hasLetters(bare) && /\s/.test(bare)) out.push({ text: bare, file, line: n });
  return out;
}

const SMALL_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "but",
  "or",
  "nor",
  "for",
  "so",
  "yet",
  "as",
  "at",
  "by",
  "in",
  "of",
  "off",
  "on",
  "per",
  "to",
  "up",
  "via",
  "vs",
  "with",
  "from",
  "into",
]);

/** Words that break the casing, for the message; empty when the string follows it. */
export function casingProblems(text: string, casing: "sentence" | "title"): string[] {
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length < 2) return [];
  const bad: string[] = [];
  words.forEach((raw, i) => {
    const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!w || /\p{N}/u.test(w) || w === w.toUpperCase()) return; // numbers, acronyms (PDF, OK)
    if (casing === "sentence") {
      const afterStop = i > 0 && /[.!?:]$/.test(words[i - 1]!);
      if (i > 0 && !afterStop && /^\p{Lu}\p{Ll}/u.test(w)) bad.push(w);
    } else {
      const edge = i === 0 || i === words.length - 1;
      if ((edge || !SMALL_WORDS.has(w.toLowerCase())) && /^\p{Ll}/u.test(w)) bad.push(w);
    }
  });
  return bad;
}

const SCOPE_TAG: Record<CopyScope, RegExp> = {
  button: /^(button|\w*Button)$/,
  heading: /^(h[1-6]|\w*Heading|\w*Title)$/,
  label: /^(label|\w*Label)$/,
  link: /^(a|\w*Link)$/,
};

function inScope(s: UiString, scope: CopyScope | undefined): boolean {
  if (!scope) return true;
  if (scope === "label" && (s.attr === "label" || s.attr === "aria-label")) return true;
  return s.tag !== undefined && SCOPE_TAG[scope].test(s.tag);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Keep quoted parts short so a message always fits the finding schema. */
function clip(s: string, max = 120): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Every UI string the step added, in markup files. */
export function addedUiStrings(diff: CriticInput["diff"]): UiString[] {
  const out: UiString[] = [];
  for (const [file, added] of addedLineSets(diff)) {
    if (!MARKUP_FILE.test(file) || TEST_FILE.test(file)) continue;
    const text = diff.after[file] ?? Object.entries(diff.after).find(([k]) => k.replace(/\\/g, "/") === file)?.[1] ?? "";
    const lines = text.split(/\r?\n/);
    for (const n of [...added].sort((a, b) => a - b)) {
      const prev = lines[n - 2]?.trimEnd() ?? "";
      out.push(...uiStringsOnLine(lines[n - 1] ?? "", file, n, prev.endsWith(">") && !prev.endsWith("=>")));
    }
  }
  return out;
}

export function reviewCopy(input: CriticInput): CriticFinding[] {
  const guide = input.project?.styleGuide;
  if (!guide?.trim()) return [];
  const rules = parseStyleGuide(guide);
  if (!rules.length) return [];
  const out: CriticFinding[] = [];
  for (const s of addedUiStrings(input.diff)) {
    const at = { critic: COPY_CRITIC_ID, file: s.file, line: s.line };
    for (const rule of rules) {
      if (rule.kind === "banned") {
        for (const phrase of rule.phrases) {
          if (!new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(phrase)}(?![\\p{L}\\p{N}])`, "iu").test(s.text)) continue;
          out.push({
            ...at,
            severity: rule.severity,
            rule: "banned-phrase",
            message: `“${clip(s.text)}” says “${clip(phrase)}”, which ${STYLE_GUIDE_FILE} rules out (line ${rule.line}: ${clip(rule.text)}).`,
          });
        }
      } else if (inScope(s, rule.scope)) {
        const bad = casingProblems(s.text, rule.casing);
        if (bad.length) {
          out.push({
            ...at,
            severity: rule.severity,
            rule: `${rule.casing}-case`,
            message: `“${clip(s.text)}” isn't in ${rule.casing} case (${clip(bad.join(", "))}); ${STYLE_GUIDE_FILE} line ${rule.line}: ${clip(rule.text)}`,
          });
        }
      }
    }
  }
  return out;
}

export const copyCritic: Critic = {
  id: COPY_CRITIC_ID,
  title: "Copy",
  review: reviewCopy,
};
