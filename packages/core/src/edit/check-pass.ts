/**
 * The check pass and the on-system score (#444, master doc › Canvas screens › E15 › RN-11 Check pass, RN-12 On-system
 * score). After an agent step writes files, before it lands, inspa looks at what changed; a blocking finding sends the
 * agent back once with the findings (and the screenshots, once frames are rendered). The second result lands either
 * way, marked when it still fails. Never a loop. The shapes are `@inspa/protocol`'s (`CheckResultSchema`,
 * `StepCheckSchema`, `OnSystemScoreSchema`); this is how a step is looked at, scored and sent back.
 *
 * What it looks at today: the step's diff. Off-token values (core's off-system guardrail, after the house rules and
 * `inspa-ignore` exceptions, so a value the team allowed never sends a run back) and text/background pairs below
 * WCAG AA that the diff sets. Two hooks take the rest:
 * - {@link CheckRenderer}: renders the frames the step touched (their states and sizes, plus screens it is Used on)
 *   and screenshots them; its findings are overflow and clipping, console errors and layout shift.
 * - {@link CheckCritic}: a critic (P1-3, #455) reads the step and returns findings; its blocking ones fail the check.
 *   `criticsCheck()` (check-critics.ts) runs #455's critics through it; `runEdit` adds it unless told otherwise.
 * A hook that throws is left out of that look (the check is never the reason a step fails), and says so in a
 * non-blocking finding.
 *
 * Pure apart from the hooks: callers pass the files before and after, as for the guardrails.
 */
import type { CheckFinding, CheckResult, CheckShot, OnSystemScore, StepCheck } from "@inspa/protocol";
import { checkContrastDiff } from "../guardrails/contrastDiff.js";
import { contrastFindingText } from "../guardrails/contrast.js";
import { addedLines, CHECKED_EXTENSIONS, type Finding, type TokenInput } from "../guardrails/offSystem.js";
import { splitVariants } from "../tailwind/classes.js";

/** Most findings one result keeps (`MAX_CHECK_FINDINGS` in `@inspa/protocol`). */
const MAX_FINDINGS = 50;
const MAX_SHOTS = 24;

/** What a hook is given: the step as it is now. */
export interface CheckInput {
  /** Absolute project root. */
  root: string;
  /** 1 for the agent's first write, 2 for the retry. */
  attempt: number;
  /** The step's files, root-relative. */
  files: readonly string[];
  /** File → contents before the step (missing: the file is new). */
  before: Readonly<Record<string, string>>;
  /** File → contents now (missing: deleted or not read). */
  after: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  /** The project's tokens, when known (for critics). */
  tokens?: TokenInput;
  /** Critics only: the screenshots this look's renderer took. */
  shots?: readonly CheckShot[];
  /** Critics only: what inspa's own checks (and the renderer) already found on this look, so a critic doesn't repeat it. */
  seen?: readonly CheckFinding[];
}

/** Renders the frames a step touched and looks at them (the render half of RN-11; wired by the daemon). */
export interface CheckRenderer {
  render(input: CheckInput): Promise<{ shots: CheckShot[]; findings: CheckFinding[] }>;
}

/** A critic (P1-3, #455): reads a step, never edits it. Its blocking findings fail the check. */
export interface CheckCritic {
  /** Shown as the finding's `by` when the finding names no critic of its own. */
  name: string;
  review(input: CheckInput): Promise<CheckFinding[]>;
}

export interface CheckPassOptions {
  render?: CheckRenderer;
  critics?: readonly CheckCritic[];
  /** false: look and score, but never send the agent back. Default true. */
  retry?: boolean;
}

/** A component the project has, for the score: its name (`Button`). */
export interface ScoreComponent {
  name: string;
}

export interface CheckStepInput extends CheckInput {
  /** The off-system findings on the step, already through the house rules and exceptions (`runEdit`'s `findings`). */
  findings: readonly Finding[];
  tokens?: TokenInput;
  components?: readonly ScoreComponent[];
  /** A Tailwind project's theme token names (`tailwindTokens(theme)`): its utility classes count in the score. */
  tailwind?: readonly string[];
  options?: CheckPassOptions;
}

/** Off-system findings that are values: they count as raw in the score, and the value kinds block. */
const VALUE_KINDS = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);

const cssVar = (name: string) => `var(${name.startsWith("--") ? name : `--${name}`})`;

/**
 * An off-system finding as a check finding. A raw value blocks when there is a token to use instead; with none (a new
 * project has no tokens at all) the agent has nothing to change it to, so it is advice, as a rebuilt component is.
 */
export function offTokenFinding(f: Finding): CheckFinding | undefined {
  if (VALUE_KINDS.has(f.kind)) {
    const use = f.suggestion ? `; use ${cssVar(f.suggestion)}` : "; no token is close";
    return {
      kind: "off-token",
      message: `${f.value} is not a token${use}`,
      file: f.file,
      line: f.line,
      value: f.value,
      ...(f.suggestion ? { suggestion: f.suggestion } : {}),
      blocking: !!f.suggestion,
    };
  }
  if (f.kind === "rebuilt-component") {
    const use = f.suggestion ? `; use <${f.suggestion}>` : "";
    return {
      kind: "off-token",
      message: `${f.message ?? `A raw <${f.value}> where the system has a component`}${use}`.replace(/[\r\n]+/g, " "),
      file: f.file,
      line: f.line,
      value: f.value,
      ...(f.suggestion ? { suggestion: f.suggestion } : {}),
      blocking: false,
    };
  }
  return undefined;
}

/** Escape for a RegExp. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A line that is a comment, or declares a custom property (defining a token is neither on nor off the system). */
const SKIPPED_LINE = /^\s*(\/\/|\/?\*|--[\w-]+\s*:)/;

/**
 * RN-12: the on-system score of a step. Of the values it added (on added lines of `.ts`, `.tsx`, `.jsx` and `.css`
 * files): `tokens` counts references to project tokens (`var(--name…)`; any `var(--x)` when the project has no token
 * list), `components` counts uses of the project's components (`<Button`), and `raw` counts the off-system findings
 * that are values or a raw element where a component exists. `findings` are the step's findings after the house rules
 * and `inspa-ignore` exceptions: a value the team allowed is left out of the count, neither raw nor on-system.
 *
 * In a Tailwind project (`tailwind`: its theme's token names), a utility class on an added line that uses a theme
 * value counts as a token too (`p-4`, `hover:bg-brand/50`, `text-sm`, `rounded-md`; see {@link tailwindClassToken}).
 * Only class lists are read: `className`/`class` strings and the strings in a `cn`/`clsx`/`cva`/`twMerge` call, even
 * when the list spans lines; a class counts when its own line is added. An arbitrary value with a raw colour (`bg-[#d92d20]`) is already an off-system finding, so it counts once, as
 * raw; a class that names no theme value (`flex`, `p-13`) counts neither way.
 */
export function onSystemScore(input: {
  before: Readonly<Record<string, string>>;
  after: Readonly<Record<string, string>>;
  findings: readonly Finding[];
  tokens?: TokenInput;
  components?: readonly ScoreComponent[];
  tailwind?: readonly string[];
}): OnSystemScore {
  const names = tokenNames(input.tokens);
  // Only the theme makes utilities: a project variable outside `@theme` (`:root { --color-accent }`) gives no `bg-accent`.
  const theme = input.tailwind?.length ? new Set(input.tailwind) : undefined;
  const comps = [...new Set((input.components ?? []).map((c) => c.name).filter((n) => /^[A-Z][\w$]*$/.test(n)))];
  const compRe = comps.length ? new RegExp(`<(${comps.map(esc).join("|")})(?![\\w$.])`, "g") : undefined;
  let tokens = 0;
  let components = 0;
  for (const rawFile of Object.keys(input.after)) {
    const file = rawFile.replace(/\\/g, "/");
    if (!CHECKED_EXTENSIONS.some((ext) => file.endsWith(ext)) && !file.endsWith(".jsx")) continue;
    const after = input.after[rawFile] ?? "";
    // Class lists are read over the whole file, so a `cn(` whose strings sit on the lines below still counts them.
    const classes = theme ? classesByLine(after) : undefined;
    for (const { line, text } of addedLines(input.before[rawFile] ?? input.before[file], after)) {
      if (SKIPPED_LINE.test(text)) continue;
      for (const m of text.matchAll(/\bvar\(\s*(--[\w-]+)/g)) if (!names || names.has(m[1]!)) tokens++;
      if (compRe) for (const _ of text.matchAll(compRe)) components++;
      if (theme) for (const cls of classes?.get(line) ?? []) if (tailwindClassToken(cls, theme, names)) tokens++;
    }
  }
  const raw = input.findings.filter((f) => VALUE_KINDS.has(f.kind) || f.kind === "rebuilt-component").length;
  return scoreOf(tokens, components, raw);
}

function scoreOf(tokens: number, components: number, raw: number): OnSystemScore {
  const all = tokens + components + raw;
  return { tokens, components, raw, ...(all ? { share: Math.round(((tokens + components) / all) * 1000) / 1000 } : {}) };
}

/** Where a class list starts: a `className=`/`class=` attribute or a class helper call. */
const CLASS_CONTEXT = /\bclass(?:Name)?\s*=|\b(?:cn|clsx|cx|cva|tv|twMerge|twJoin|classNames|classnames)\s*\(/g;
const STRING_LITERAL = /(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;
/** A comment inside a class list (a `//` after a space, so a URL's `//` in a string is kept). */
const COMMENT = /(?<=^|\s)\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
/** The longest class list read; an unbalanced one stops here instead of running to the end of the file. */
const MAX_CLASS_LIST = 4000;

/** The class names in the class lists on one line of code (no class list: none). */
export function classesOnLine(text: string): string[] {
  return [...classesByLine(text).values()].flat();
}

/**
 * The class names in a file's class lists, by 1-based line: the strings in a `className`/`class` value (a quoted
 * string, or the whole `{…}` expression) and in a class helper call's `(…)`, however many lines they span. A class
 * list nested in another (`className={cn(…)}`) is read once.
 */
export function classesByLine(text: string): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const newlines: number[] = [];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) newlines.push(i);
  const lineOf = (at: number) => {
    let lo = 0;
    let hi = newlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newlines[mid]! < at) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
  const re = new RegExp(CLASS_CONTEXT.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // A `cn(` in a comment opens no list.
    if (/^\s*(\/\/|\/?\*)/.test(text.slice(text.lastIndexOf("\n", m.index) + 1, m.index))) continue;
    const span = classListSpan(text, m.index + m[0].length);
    if (!span) continue;
    const code = text.slice(span.start, span.end).replace(COMMENT, (x) => " ".repeat(x.length));
    for (const s of code.matchAll(STRING_LITERAL)) {
      const bodyAt = span.start + s.index! + 1;
      const body = s[2]!.replace(/\$\{[^}]*\}/g, (x) => " ".repeat(x.length));
      for (const cls of body.matchAll(/\S+/g)) {
        const line = lineOf(bodyAt + cls.index!);
        const list = out.get(line);
        if (list) list.push(cls[0]);
        else out.set(line, [cls[0]]);
      }
    }
    re.lastIndex = Math.max(re.lastIndex, span.end);
  }
  return out;
}

/**
 * The text a class list covers, from just after its `=` or `(`: a quoted attribute value, a `{…}` expression, or the
 * rest of a call up to its `)`. Brackets inside strings don't count. Undefined when an attribute has no value there.
 */
function classListSpan(text: string, from: number): { start: number; end: number } | undefined {
  let i = from;
  let close = ")";
  let depth = 1;
  if (text[from - 1] === "=") {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      return { start: i, end: end === -1 ? Math.min(text.length, i + MAX_CLASS_LIST) : end + 1 };
    }
    if (c !== "{") return undefined;
    close = "}";
    i++;
  }
  const start = i;
  const limit = Math.min(text.length, start + MAX_CLASS_LIST);
  const open = close === ")" ? "(" : "{";
  while (i < limit) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      i++;
      while (i < limit && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "/" && text[i + 1] === "/") {
      // A comment's apostrophe (`// don't`) must not open a string that swallows the rest of the list.
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? limit : nl;
    } else if (c === "/" && text[i + 1] === "*") {
      const endComment = text.indexOf("*/", i + 2);
      i = endComment === -1 ? limit : endComment + 1;
    } else if (c === open) depth++;
    else if (c === close && --depth === 0) return { start, end: i };
    i++;
  }
  return { start, end: limit };
}

const SPACING_CLASS = /^(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|start|end|scroll-[mp][xytrblse]?)-(.+)$/;
const COLOR_CLASS =
  /^(?:bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|accent|caret|decoration|divide|placeholder|shadow)-(.+)$/;
const RADIUS_CLASS = /^rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?-(.+)$/;

/** The theme token names a utility's value could be, most likely first (`text-sm`: a size, then a colour). */
function classTokenNames(base: string): string[] {
  const out: string[] = [];
  const add = (re: RegExp, to: (k: string) => string[]) => {
    const k = re.exec(base)?.[1];
    if (k) out.push(...to(k));
  };
  add(SPACING_CLASS, (k) => [`--spacing-${k.replace(".", "_")}`]);
  add(/^text-(.+)$/, (k) => [`--text-${k}`]);
  add(COLOR_CLASS, (k) => [`--color-${k}`]);
  add(RADIUS_CLASS, (k) => [`--radius-${k}`]);
  add(/^font-(.+)$/, (k) => [`--font-weight-${k}`, `--font-${k}`]);
  add(/^leading-(.+)$/, (k) => [`--leading-${k}`]);
  add(/^tracking-(.+)$/, (k) => [`--tracking-${k}`]);
  add(/^shadow-(.+)$/, (k) => [`--shadow-${k}`]);
  return out;
}

/**
 * The theme token a Tailwind utility class uses, if any: `md:hover:bg-brand/50` → `--color-brand`, `-mt-0.5` →
 * `--spacing-0_5`, `text-sm` → `--text-sm`, `bg-(--brand)` (v4's variable shorthand) → `--brand`. Undefined for a
 * class with no theme value: a keyword (`flex`), a step the theme lacks, or an arbitrary value (`p-[13px]`).
 */
export function tailwindClassToken(cls: string, theme: ReadonlySet<string>, vars?: ReadonlySet<string>): string | undefined {
  const base = splitVariants(cls)
    .base.replace(/^-/, "")
    .replace(/\/(?:\d+|\[[^\]]*\]|\([^)]*\))$/, "");
  // `bg-(--x)` reads any custom property, so a project token outside the theme counts there; a bare class does not.
  const shorthand = /^[\w-]+-\((--[\w-]+)\)$/.exec(base)?.[1];
  if (shorthand) return theme.has(shorthand) || vars?.has(shorthand) ? shorthand : undefined;
  if (/[[\]()]/.test(base)) return undefined;
  return classTokenNames(base).find((n) => theme.has(n));
}

/** A hand-off's (or a run's) score: its steps' counts added up, never their shares averaged. */
export function sumOnSystem(scores: ReadonlyArray<OnSystemScore | undefined>): OnSystemScore {
  let t = 0;
  let c = 0;
  let r = 0;
  for (const s of scores) {
    if (!s) continue;
    t += s.tokens;
    c += s.components;
    r += s.raw;
  }
  return scoreOf(t, c, r);
}

/** `--a` names in a token list; undefined when there is none (then any `var(--x)` counts). */
function tokenNames(tokens: TokenInput | undefined): Set<string> | undefined {
  if (!tokens) return undefined;
  const list = Array.isArray(tokens) ? (tokens as ReadonlyArray<{ name: string }>).map((t) => t.name) : Object.keys(tokens);
  if (!list.length) return undefined;
  return new Set(list.map((n) => (n.trim().startsWith("--") ? n.trim() : `--${n.trim()}`)));
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/[\r\n]+/g, " ").slice(0, 300) || "unknown error";

/** Blocking findings first, then by file and line, capped. */
function capFindings(all: CheckFinding[]): { findings: CheckFinding[]; more?: number } {
  const sorted = [...all].sort(
    (a, b) => Number(b.blocking) - Number(a.blocking) || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0),
  );
  const findings = sorted.slice(0, MAX_FINDINGS);
  return sorted.length > MAX_FINDINGS ? { findings, more: sorted.length - MAX_FINDINGS } : { findings };
}

/** One look at a step: its findings, its screenshots when a renderer ran, and its on-system score. */
export async function checkStep(input: CheckStepInput): Promise<CheckResult> {
  const t0 = Date.now();
  const out: CheckFinding[] = [];
  for (const f of input.findings) {
    const c = offTokenFinding(f);
    if (c) out.push(c);
  }
  try {
    for (const f of checkContrastDiff({ before: input.before, after: input.after, ...(input.tokens ? { tokens: input.tokens } : {}) })) {
      out.push({
        kind: "contrast",
        message: contrastFindingText(f, (s) => s),
        file: f.file,
        line: f.line,
        value: f.foreground,
        ...(f.suggestion ? { suggestion: f.suggestion.token } : {}),
        blocking: true,
      });
    }
  } catch {
    // unreadable styles: the other findings still stand
  }
  const hook: CheckInput = {
    root: input.root,
    attempt: input.attempt,
    files: input.files,
    before: input.before,
    after: input.after,
    ...(input.signal ? { signal: input.signal } : {}),
  };
  let shots: CheckShot[] | undefined;
  let rendered = false;
  if (input.options?.render) {
    try {
      const r = await input.options.render.render(hook);
      shots = r.shots.slice(0, MAX_SHOTS);
      out.push(...r.findings);
      rendered = true;
    } catch (err) {
      out.push({ kind: "console", message: `The frames could not be rendered: ${errText(err)}`, blocking: false });
    }
  }
  const seen = [...out];
  for (const critic of input.options?.critics ?? []) {
    try {
      const review = { ...hook, ...(input.tokens ? { tokens: input.tokens } : {}), ...(shots?.length ? { shots } : {}), seen };
      for (const f of await critic.review(review)) out.push({ by: critic.name, ...f });
    } catch (err) {
      out.push({ kind: "critic", message: `${critic.name} could not review this step: ${errText(err)}`, by: critic.name, blocking: false });
    }
  }
  const { findings, more } = capFindings(out);
  return {
    attempt: input.attempt,
    passed: !findings.some((f) => f.blocking),
    findings,
    ...(more ? { more } : {}),
    rendered,
    ...(shots?.length ? { shots } : {}),
    score: onSystemScore(input),
    durationMs: Date.now() - t0,
  };
}

/** A count and a noun: `2 values off-token`. */
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for the step's trail: "2 values off-token · 1 contrast issue", or "on-system 100%". */
export function checkLine(r: CheckResult): string {
  const blocking = r.findings.filter((f) => f.blocking);
  const byKind = (k: CheckFinding["kind"]) => blocking.filter((f) => f.kind === k).length;
  const parts = [
    byKind("off-token") && `${count(byKind("off-token"), "value")} off-token`,
    byKind("contrast") && count(byKind("contrast"), "contrast issue"),
    byKind("overflow") && count(byKind("overflow"), "overflow"),
    byKind("console") && count(byKind("console"), "console error"),
    byKind("layout-shift") && count(byKind("layout-shift"), "layout shift"),
    byKind("critic") && count(byKind("critic"), "critic finding"),
  ].filter((p): p is string => typeof p === "string");
  const score = r.score.share === undefined ? "" : `on-system ${Math.round(r.score.share * 100)}%`;
  if (!parts.length) return score ? `Checked · ${score}` : "Checked";
  return [...parts, ...(score ? [score] : [])].join(" · ");
}

/**
 * What goes back to the agent with the retry, added to its prompt. Prose and numbered lines only: never a
 * `- prop: value` line or a `<Tag> at file:line:` head, which agents (and the FakeAgent) read as styles to write.
 */
export function retryNote(r: CheckResult): string {
  const lines = r.findings
    .filter((f) => f.blocking)
    .map((f, i) => {
      const where = f.file ? `${f.file}${f.line ? ` line ${f.line}` : ""}: ` : f.frame ? `${f.frame}: ` : "";
      return `${i + 1}. ${where}${f.message}${f.by ? ` (from ${f.by})` : ""}`;
    });
  const shots = r.shots?.length ? `\nScreenshots of the frames you changed are attached: ${r.shots.map((s) => s.path).join(", ")}.` : "";
  return (
    [
      "inspa checked the change you just made and it is not ready to land yet. Fix exactly these, use the project's tokens and components, and keep the rest of your change as it is:",
      ...lines,
      // Blocking findings are kept first, so what was left out is only more of them when nothing else was kept.
      ...(r.more && lines.length === r.findings.length ? [`(and ${r.more} more like these)`] : []),
      // The nearest token is often the one the element had before: taking it would quietly undo the change.
      ...(looksOnly(r)
        ? [
            "The change the designer asked for must still show when you are done. If a token named above is what the element already had before your change, don't go back to it: use the next token in the direction they asked for, or a calc() or color-mix() on a token when there is none.",
          ]
        : []),
    ].join("\n") + shots
  );
}

/** Every blocking finding is about how the step looks (a raw value, a contrast pair), not about code that breaks. */
export function looksOnly(r: CheckResult): boolean {
  const blocking = r.findings.filter((f) => f.blocking);
  return blocking.length > 0 && blocking.every((f) => f.kind === "off-token" || f.kind === "contrast");
}

/** What the step lands with, from the first look and, when it was sent back, the retry's. */
export function stepCheck(first: CheckResult, retry?: CheckResult): StepCheck {
  if (!retry) return { result: first, retried: false, marked: !first.passed };
  return { result: retry, first, retried: true, marked: !retry.passed };
}

/** Simple mode (master doc › E15 › RN-11 › Simple): "Checked" or "Needs a look"; no score. */
export function checkStatus(c: StepCheck): "Checked" | "Needs a look" {
  return c.marked ? "Needs a look" : "Checked";
}
