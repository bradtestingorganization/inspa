/**
 * Guardrail rules, first part (#754 via #1376): inline exceptions.
 *
 * A value that is off the design system on purpose is marked where it is written:
 *
 *   // inspa-ignore-next-line                 the next line, every kind
 *   // inspa-ignore-next-line spacing         only spacing findings
 *   {/* inspa-ignore-next-line color radius *\/}   between JSX children
 *   padding: 13px; /* inspa-ignore-line *\/   this line
 *
 * `next-line` before a JSX opening tag that runs over several lines covers the whole tag, so
 * one comment above an element covers its `style` and `className` wherever they wrap. Words
 * after the kinds are a free note (`inspa-ignore-next-line spacing: optical alignment`).
 *
 * The Design Check (`inspa check`, the edit result, the handoff check) and the live page
 * check in the editor all read these through `applyRules` / `isIgnored`, so an exception
 * marked in one place is honoured in the others.
 *
 * Second part (#1496, the rest of #754): team rules, the `"check"` key of `inspa.config.json`
 * (a level per kind, ignored folders, allowed values). Their format and reader are in
 * ./config-rules.ts; `applyRules` applies them when it is given `rules`, after the inline
 * exceptions, so every caller filters the same way.
 *
 * Not for the browser: ./config-rules.ts reads the config file (node:fs).
 */

import { LEGACY_NAME } from "../legacy-names.js";
import { CHECK_KINDS, judgeFinding, type LoadedCheckRules, type RuleSeverity } from "./config-rules.js";

export * from "./config-rules.js";

/** The kinds a directive can name: core's `FindingKind` (the page check uses the first four). */
export const IGNORE_KINDS = CHECK_KINDS;
export type IgnoreKind = (typeof IGNORE_KINDS)[number];

export const IGNORE_NEXT_LINE = "inspa-ignore-next-line";
export const IGNORE_LINE = "inspa-ignore-line";

export interface IgnoreDirective {
  /** 1-based line the comment is on. */
  line: number;
  form: "next-line" | "line";
  /** The kinds it covers, or null for every kind. */
  kinds: string[] | null;
  /** First and last line it covers (1-based, inclusive). */
  from: number;
  to: number;
}

// Also the pre-rename spelling (LEGACY_NAME, legacy-names.ts), still found in user code (#1641).
const DIRECTIVE = new RegExp(String.raw`(?:\/\/|\/\*)\s*(?:inspa|${LEGACY_NAME})-ignore-(next-line|line)(?![\w-])([^\n]*)`);

/** How far a JSX opening tag is followed when looking for its end. */
const MAX_TAG_LINES = 80;

/** The kinds named right after a directive (`spacing, color: a note` → spacing, color); none = every kind. */
export function parseIgnoreKinds(rest: string): string[] | null {
  const kinds: string[] = [];
  for (const raw of rest.replace(/\*\/.*$/, "").trim().split(/[\s,]+/)) {
    const word = raw.replace(/[:.;]+$/, "").toLowerCase();
    if (!(IGNORE_KINDS as readonly string[]).includes(word)) break;
    if (!kinds.includes(word)) kinds.push(word);
    if (/[:.;]$/.test(raw)) break; // `spacing: the note starts here`
  }
  return kinds.length ? kinds : null;
}

/**
 * The last line of the JSX opening tag that starts on `lines[index]` and is still open at the
 * end of that line (0-based index in, 0-based index out); `index` when there is none.
 */
function tagEnd(lines: readonly string[], index: number): number {
  const first = lines[index] ?? "";
  // The last `<Name` on the line: an earlier tag that closed on this line is not the open one.
  let at = -1;
  for (const m of first.matchAll(/<[A-Za-z_$]/g)) at = m.index;
  if (at < 0) return index;
  let depth = 0;
  let quote = "";
  for (let i = index; i < lines.length && i - index <= MAX_TAG_LINES; i++) {
    const text = lines[i]!;
    for (let j = i === index ? at + 1 : 0; j < text.length; j++) {
      const c = text[j]!;
      if (quote) {
        if (c === "\\") j++;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth <= 0 && text[j - 1] !== "=") return i;
    }
    if (quote !== "`") quote = ""; // only template strings run over a line end
  }
  return index;
}

/** Every `inspa-ignore-*` comment in a file, with the lines it covers. */
export function parseIgnores(code: string): IgnoreDirective[] {
  if (!code.includes("inspa-ignore-") && !code.includes(`${LEGACY_NAME}-ignore-`)) return [];
  const lines = code.split(/\r?\n/);
  const out: IgnoreDirective[] = [];
  lines.forEach((text, i) => {
    const m = DIRECTIVE.exec(text);
    if (!m) return;
    const kinds = parseIgnoreKinds(m[2] ?? "");
    const line = i + 1;
    if (m[1] === "line") out.push({ line, form: "line", kinds, from: line, to: line });
    else out.push({ line, form: "next-line", kinds, from: line + 1, to: tagEnd(lines, i + 1) + 1 });
  });
  return out;
}

/** Does a directive cover `line` for `kind`? */
export function isIgnored(directives: readonly IgnoreDirective[], line: number, kind: string): boolean {
  return directives.some((d) => line >= d.from && line <= d.to && (!d.kinds || d.kinds.includes(kind)));
}

/** The kinds ignored at `line`: `["*"]` when a directive without kinds covers it, else the named ones (maybe none). */
export function ignoredKindsAt(directives: readonly IgnoreDirective[], line: number): string[] {
  const kinds = new Set<string>();
  for (const d of directives) {
    if (line < d.from || line > d.to) continue;
    if (!d.kinds) return ["*"];
    for (const k of d.kinds) kinds.add(k);
  }
  return [...kinds];
}

export interface ApplyRulesOptions {
  /** File path → its contents now (the same keys the findings' `file` uses). */
  contents: Readonly<Record<string, string>>;
  /** The team rules (`checkRulesFor(root)` or `loadCheckRules(root)` in ./config-rules.ts). Absent: inline exceptions only. */
  rules?: LoadedCheckRules;
  /** The folder the findings' `file` paths are relative to, for the rules' `ignore` globs. Default: the root the rules were loaded for. */
  base?: string;
}

/** How many findings the team rules silenced, by reason. */
export interface SilencedCounts {
  /** The file matches an `ignore` glob. */
  ignore: number;
  /** The kind is `"off"`. */
  off: number;
  /** The value is on the `allow` list. */
  allow: number;
}

export interface AppliedRules<F> {
  /**
   * What still counts. When a team rules file applies, each finding is a copy that also carries
   * its `severity` (`"warn"` or `"error"`: the level set for its kind, else the default).
   */
  findings: Array<F & { severity?: RuleSeverity }>;
  /** Marked as intentional in the source: not counted, kept so callers can say how many. */
  intentional: F[];
  /** Silenced by the team rules (`ignore`, `"off"`, `allow`): not counted, kept so callers can say how many. */
  silenced: F[];
  silencedBy: SilencedCounts;
}

/**
 * Split findings into those that count, those an inline `inspa-ignore-*` comment marks as
 * intentional, and those the team rules in `inspa.config.json` silence. The one filter every
 * design check goes through.
 */
export function applyRules<F extends { file: string; line: number; kind: string; value?: string }>(findings: readonly F[], opts: ApplyRulesOptions): AppliedRules<F> {
  const cache = new Map<string, IgnoreDirective[]>();
  const directivesOf = (file: string): IgnoreDirective[] => {
    let d = cache.get(file);
    if (!d) {
      const code = opts.contents[file] ?? opts.contents[file.replace(/\\/g, "/")] ?? opts.contents[file.replace(/\//g, "\\")];
      d = typeof code === "string" ? parseIgnores(code) : [];
      cache.set(file, d);
    }
    return d;
  };
  const out: AppliedRules<F> = { findings: [], intentional: [], silenced: [], silencedBy: { ignore: 0, off: 0, allow: 0 } };
  const team = opts.rules?.file && !opts.rules.errors.length ? opts.rules : undefined;
  for (const f of findings) {
    if (isIgnored(directivesOf(f.file), f.line, f.kind)) {
      out.intentional.push(f);
      continue;
    }
    if (!team) {
      out.findings.push(f);
      continue;
    }
    const verdict = judgeFinding(team, f, opts.base);
    if (verdict.action === "keep") out.findings.push({ ...f, severity: verdict.severity });
    else {
      out.silenced.push(f);
      out.silencedBy[verdict.action]++;
    }
  }
  return out;
}
