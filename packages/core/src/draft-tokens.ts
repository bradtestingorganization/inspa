/**
 * Proposed tokens (#137), from the master doc's drafts rules: "An off-system value in a draft is a
 * proposed token, shown in Design check as a proposal, not an error." The intent record lists them
 * under `## Off-system` (`--radius-xl: 20px  proposed token, not in tokens.css`).
 *
 * {@link proposedTokens} finds and names them: every literal colour, length (spacing, font size),
 * radius or shadow in a draft's takes that matches none of the project's tokens. It reuses the
 * project's token reader (`discoverTokens`) and the design check's value matcher (`checkDiff`), so
 * a draft's proposals are exactly the values the design check would flag there. {@link isDraftFile}
 * tells the design check which findings to show as proposals instead of errors.
 *
 * Only reads. The format is in `docs/drafts.md`.
 */
import { readdirSync, readFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { discoverTokens, loadConfig } from "./context.js";
import { DRAFT_SHOTS_DIR, DRAFTS_PATH, draftDir, isDraftName } from "./design-workspace.js";
import { CHECKED_EXTENSIONS, checkDiff, parseColor, type Finding } from "./guardrails/offSystem.js";

/** What a proposed token is for; also the default name prefix (`--radius-<n>`). */
export type ProposedTokenProperty = "color" | "spacing" | "font-size" | "radius" | "shadow";

export interface ProposedToken {
  /** The take the value was first seen in: the file's name without its extension (`A`, `StatCardDense`). */
  take: string;
  /** That file, relative to the project root, with `/` separators. */
  file: string;
  /** 1-based line of the value in that file. */
  line: number;
  property: ProposedTokenProperty;
  /** The value as written (`20px`, `#ff3366`, `0 2px 8px rgba(0, 0, 0, 0.12)`). */
  value: string;
  /** A free token name in the project's naming: `--radius-xl` next to `--radius-lg`, else `--<property>-<n>`. */
  suggestedName: string;
}

type Token = { name: string; value: string };

/**
 * Probe tokens that make the matcher report every off-scale font size and radius even in a project
 * with no tokens of that scale (it skips a scale the project lacks). Their values are no real length.
 * They also make the matcher's token list non-empty, so in a project with no tokens a raw fallback
 * (`var(--brand, #ff0000)`) is checked and proposed, as the matcher does once a project has any token.
 */
const SCALE_PROBES: readonly Token[] = [
  { name: "--inspa-probe-radius", value: "-1px" },
  { name: "--inspa-probe-font-size", value: "-1px" },
];

/** Token names of each family, as the matcher reads them (`SCALE_TOKEN_NAME`, `SPACING_TOKEN_NAME`). */
const FAMILY_NAME: Record<Exclude<ProposedTokenProperty, "color">, RegExp> = {
  spacing: /(^|[^a-z])spac(e|ing)([^a-z]|$)/i,
  "font-size": /font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)/i,
  radius: /radius|rounded|corner/i,
  shadow: /shadow|elevation/i,
};

/**
 * The start of a shadow declaration, up to its value: `box-shadow: `, `boxShadow: `, `"text-shadow": `.
 * Group 1 is the `-` of a CSS name; group 2 the quote of a quoted JS key.
 */
const SHADOW_HEAD = /\b(?:box|text)(-?)shadow(["']?)\s*:\s*/gi;

/** A shadow declaration on one line: its value's span, and the literal shadows in it. */
type ShadowDecl = {
  /** Where the declaration starts (its property name). */
  head: number;
  /** The value's span, `[start, end)`, quotes included. */
  start: number;
  end: number;
  /** Each literal shadow in the value: its span (quotes included) and its text (without them). */
  literals: { start: number; end: number; value: string }[];
};

/** Index of the quote closing the string that opens at `open`, or the line's length if it runs on. */
function closingQuote(line: string, open: number): number {
  const q = line[open];
  for (let i = open + 1; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === q) return i;
  }
  return line.length;
}

/** `end` moved back over trailing whitespace, no further than `start`. */
function trimEnd(line: string, start: number, end: number): number {
  while (end > start && /\s/.test(line[end - 1]!)) end--;
  return end;
}

/**
 * A CSS value (`box-shadow: 0 1px 2px #000, 0 2px 4px #000;`) ends at `;`, at a brace, at a quote
 * (the end of a `style="…"` string) or at a template's `${`. The whole value is one literal shadow.
 */
function cssShadowValue(line: string, from: number): Omit<ShadowDecl, "head"> {
  let i = from;
  while (i < line.length && !/[;{}"'`]/.test(line[i]!) && !(line[i] === "$" && line[i + 1] === "{")) i++;
  const end = trimEnd(line, from, i);
  const value = line.slice(from, end).replace(/\s*!important$/i, "");
  return { start: from, end, literals: value.trim() ? [{ start: from, end, value }] : [] };
}

/**
 * A JS value (`boxShadow: "0 2px 8px #000"`, `boxShadow: theme.shadow.md`, `boxShadow: on ? "…" : "none"`)
 * is an expression: it ends at a `,`, `;` or closing bracket outside any bracket or string. Its
 * literal shadows are its string literals; an expression with none (an identifier, a member
 * access) is no literal, so it is no proposal.
 */
function jsShadowValue(line: string, from: number): Omit<ShadowDecl, "head"> {
  const literals: ShadowDecl["literals"] = [];
  let depth = 0;
  let i = from;
  for (; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const close = closingQuote(line, i);
      literals.push({ start: i, end: Math.min(close + 1, line.length), value: line.slice(i + 1, close) });
      i = close;
    } else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) break;
      depth--;
    } else if ((c === "," || c === ";") && depth === 0) break;
  }
  return { start: from, end: trimEnd(line, from, i), literals: literals.filter((l) => l.value.trim()) };
}

/** The shadow declarations on one line, each value bounded where its declaration ends. */
function shadowDecls(line: string): ShadowDecl[] {
  const out: ShadowDecl[] = [];
  let from = 0;
  for (const m of line.matchAll(SHADOW_HEAD)) {
    if (m.index < from) continue; // inside the previous declaration's value
    const valueStart = m.index + m[0].length;
    const css = m[1] === "-" && !m[2];
    const decl = css ? cssShadowValue(line, valueStart) : jsShadowValue(line, valueStart);
    out.push({ head: m.index, ...decl });
    from = Math.max(decl.end, valueStart);
  }
  return out;
}

/** T-shirt steps, smallest first. */
const SIZES = ["4xs", "3xs", "2xs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"];
const SIZE_ALIASES: Record<string, string> = { xxs: "2xs", xxxs: "3xs", xxl: "2xl", xxxl: "3xl", base: "md" };

function sizeIndex(step: string): number {
  const s = step.toLowerCase();
  return SIZES.indexOf(SIZE_ALIASES[s] ?? s);
}

/** `13px` → 13, `0.875rem` → 14; NaN for anything else. */
function px(value: string): number {
  const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?\s*$/i.exec(value);
  if (!m) return NaN;
  return m[2]?.toLowerCase() === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/** Same value, for this property: colours by RGB, lengths by px, shadows by text. */
function valueKey(property: ProposedTokenProperty, value: string): string {
  if (property === "color") return parseColor(value)?.join(",") ?? normalize(value);
  if (property === "shadow") return normalize(value);
  const n = px(value);
  return Number.isFinite(n) ? String(n) : normalize(value);
}

function family(tokens: readonly Token[], property: ProposedTokenProperty): Token[] {
  if (property === "color") return tokens.filter((t) => parseColor(t.value) !== undefined);
  return tokens.filter((t) => FAMILY_NAME[property].test(t.name.replace(/^--/, "")));
}

/** Files of a draft folder that the matcher reads, skipping `shots/`. Absolute, sorted. */
function draftFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    // A folder's own files (the takes) come before its subfolders' files.
    const sorted = entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of sorted) {
      if (e.isFile() && CHECKED_EXTENSIONS.some((ext) => e.name.endsWith(ext))) out.push(path.join(d, e.name));
    }
    for (const e of sorted) {
      if (!e.isDirectory() || (d === dir && e.name === DRAFT_SHOTS_DIR) || e.name.startsWith(".") || e.name === "node_modules") continue;
      visit(path.join(d, e.name));
    }
  };
  visit(dir);
  return out;
}

type Hit = { take: string; file: string; line: number; property: ProposedTokenProperty; value: string };

const VALUE_KINDS = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);

/** The same number of spaces: blanking keeps every other value's line and column. */
const blank = (s: string) => " ".repeat(s.length);

/**
 * The matcher's findings for one file, with a shadow declaration's values folded into its shadows.
 * Each shadow declaration's value, up to where the declaration ends, is blanked before the file is
 * matched, so a value next to it on the same line (`boxShadow: "0 2px 8px #000", padding: "2px"`,
 * `boxShadow: theme.shadow.md, padding: "2px"`) is still its own proposal. Each literal shadow in
 * the value, alone on its line with its property name, decides whether it is a proposal.
 */
function fileHits(take: string, file: string, text: string, tokens: readonly Token[]): Hit[] {
  const match = (t: string) =>
    checkDiff({ before: {}, after: { [file]: t }, tokens: [...tokens, ...SCALE_PROBES] }).filter((f) => VALUE_KINDS.has(f.kind));
  const lines = text.split(/\r?\n/);
  const hits: Hit[] = [];
  const blanked = lines.map((lineText, i) => {
    let out = lineText;
    for (const d of shadowDecls(lineText)) {
      for (const lit of d.literals) {
        // Off-system when the matcher flags anything in it.
        const alone =
          blank(lineText.slice(0, d.head)) +
          lineText.slice(d.head, d.start) +
          blank(lineText.slice(d.start, lit.start)) +
          lineText.slice(lit.start, lit.end) +
          blank(lineText.slice(lit.end));
        if (match(alone).length) hits.push({ take, file, line: i + 1, property: "shadow", value: lit.value.trim() });
      }
      out = out.slice(0, d.start) + blank(out.slice(d.start, d.end)) + out.slice(d.end);
    }
    return out;
  });
  for (const f of match(blanked.join("\n"))) {
    hits.push({ take, file, line: f.line, property: f.kind as ProposedTokenProperty, value: withUnit(f.kind, f.value) });
  }
  // Line order, a line's shadows first, as the values are read.
  return hits.sort((a, b) => a.line - b.line || Number(b.property === "shadow") - Number(a.property === "shadow"));
}

/** A unitless JSX length (`borderRadius: 6`) is px: proposed as `6px`, a usable token value. */
function withUnit(kind: Finding["kind"], value: string): string {
  return kind !== "color" && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim()) ? `${value.trim()}px` : value;
}

/** A step name split off the end of a token name: `--radius-lg` → [`--radius-`, `lg`]. */
function splitStep(name: string): [string, string] | undefined {
  const m = /^(--.*-)([a-z0-9]+)$/i.exec(name);
  return m ? [m[1]!, m[2]!] : undefined;
}

/** The prefix most of the family's tokens use (`--radius-`), when they share one. */
function familyPrefix(tokens: readonly Token[]): string | undefined {
  const counts = new Map<string, number>();
  for (const t of tokens) {
    const s = splitStep(t.name);
    if (s) counts.set(s[0], (counts.get(s[0]) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [p, n] of counts) if (!best || n > counts.get(best)!) best = p;
  return best;
}

/**
 * A free name for `value` in the project's naming. Lengths extend the family's scale: past its
 * largest t-shirt step the next one up (`--radius-lg: 16px` + `20px` → `--radius-xl`), below its
 * smallest the next one down, past its largest numbered step the next number (`--space-8` → `--space-9`).
 * Otherwise the family's prefix (or `--<property>-`) and the first free number.
 */
function suggestName(property: ProposedTokenProperty, value: string, fam: readonly Token[], taken: Set<string>): string {
  const free = (name: string | undefined) => (name && !taken.has(name) ? name : undefined);
  const n = px(value);
  if (property !== "color" && property !== "shadow" && Number.isFinite(n)) {
    const steps = fam
      .map((t) => ({ split: splitStep(t.name), px: px(t.value) }))
      .filter((s): s is { split: [string, string]; px: number } => s.split !== undefined && Number.isFinite(s.px));
    const sized = steps.filter((s) => sizeIndex(s.split[1]) >= 0);
    const prefix = familyPrefix(sized.map((s) => ({ name: s.split.join(""), value: "" })));
    const scale = sized.filter((s) => s.split[0] === prefix).sort((a, b) => a.px - b.px);
    if (prefix && scale.length) {
      const top = scale[scale.length - 1]!;
      const bottom = scale[0]!;
      const up = n > top.px ? SIZES[sizeIndex(top.split[1]) + 1] : undefined;
      const down = n < bottom.px ? SIZES[sizeIndex(bottom.split[1]) - 1] : undefined;
      const name = free(up && prefix + up) ?? free(down && prefix + down);
      if (name) return name;
    }
    const numbered = steps.filter((s) => /^\d+$/.test(s.split[1]));
    const numPrefix = familyPrefix(numbered.map((s) => ({ name: s.split.join(""), value: "" })));
    const ladder = numbered.filter((s) => s.split[0] === numPrefix).sort((a, b) => a.px - b.px);
    if (numPrefix && ladder.length && n > ladder[ladder.length - 1]!.px) {
      const name = free(numPrefix + String(Math.max(...ladder.map((s) => Number(s.split[1]))) + 1));
      if (name) return name;
    }
  }
  const prefix = familyPrefix(fam.filter((t) => /^--[a-z]+-[a-z0-9]+$/i.test(t.name))) ?? `--${property}-`;
  for (let i = 1; ; i++) if (!taken.has(prefix + i)) return prefix + i;
}

/**
 * The proposed tokens of draft `name`: each literal colour, length, radius or shadow in any of its
 * takes (`inspa/drafts/<name>/**` `.ts`, `.tsx`, `.css`, not `shots/`) that matches none of the
 * project's tokens, with a suggested name. One value seen in several takes is one proposal (the
 * first, by file then line). A draft that does not exist has none. Throws on a name that is not a
 * draft name.
 */
export function proposedTokens(root: string, name: string): ProposedToken[] {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)}`);
  const files = draftFiles(draftDir(root, name));
  if (!files.length) return [];
  const tokens: Token[] = discoverTokens(root, loadConfig(root)).tokens.map((t) => ({ name: t.name, value: t.value }));

  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const abs of files) {
    const file = path.relative(root, abs).split(path.sep).join("/");
    const take = path.basename(abs).replace(/\.[^.]+$/, "");
    for (const hit of fileHits(take, file, readFileSync(abs, "utf8"), tokens)) {
      const key = `${hit.property}:${valueKey(hit.property, hit.value)}`;
      if (seen.has(key)) continue;
      // A value a token of its family already has is on-system: the design check suggests that token.
      if (family(tokens, hit.property).some((t) => valueKey(hit.property, t.value) === valueKey(hit.property, hit.value))) continue;
      seen.add(key);
      hits.push(hit);
    }
  }

  const taken = new Set(tokens.map((t) => t.name));
  return hits.map((hit) => {
    const suggestedName = suggestName(hit.property, hit.value, family(tokens, hit.property), taken);
    taken.add(suggestedName);
    return { ...hit, suggestedName };
  });
}

/**
 * True for a file under `inspa/drafts/` (absolute, or relative to `root`), so the design check can
 * show its findings as proposed tokens instead of errors. Only compares paths.
 */
export function isDraftFile(root: string, file: string): boolean {
  const abs = path.resolve(root, file);
  const rel = path.relative(path.resolve(root), abs).split(path.sep).join("/");
  return rel.startsWith(`${DRAFTS_PATH}/`) && rel.length > DRAFTS_PATH.length + 1;
}
