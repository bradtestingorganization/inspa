/**
 * FakeAgent (`INSPA_AGENT=fake`): a deterministic agent for tests and demos.
 * It makes a real, predictable edit to the JSX element at the target location.
 * The exact behaviour is documented in packages/core/README.md — the E2E test
 * depends on it, so change both together.
 */
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { toAgentError } from "@inspa/agents";
import { checkToolUse } from "@inspa/agents";
import { assertKnownSandbox } from "@inspa/agents";
import { resolveInside } from "@inspa/agents";
import { variantLetter } from "@inspa/agents";
import { runWithModes, WIDER_MARKER } from "./mode.js";
import { sendMark, throwIfAborted } from "./types.js";
import type {
  AgentAdapter,
  AgentUsage,
  EditResult,
  EditTask,
  RunOptions,
} from "./types.js";
import type { PlanRequest, VariantDirection } from "../plan.js";
import type { EditPlan, EditPlanRequest } from "../edit-plan.js";
import { writeFileAtomic } from "../atomic-write.js";
import { applyMediaRule, parseMediaStyles } from "../breakpoints.js";
import { applyStateRule } from "../state-rules.js";
import { parseFixturesBrief, writeFakeFixtures } from "./fake-fixtures.js";
import { fakeOpenEdit, fakeOpenPlan } from "@inspa/agents";
import { formatOpenPlan } from "@inspa/agents";
import {
  addUnionMember,
  copyVariantRules,
  parseAddVariant,
} from "../add-variant.js";

/** Fallback colours for `--inspa-fake-<letter>`, by variant index (cycles). */
export const FAKE_PALETTE = [
  "#fde68a",
  "#bfdbfe",
  "#bbf7d0",
  "#fecaca",
  "#e9d5ff",
] as const;

/** Moved to `@inspa/agents` (#200) with the edit prompt, which names the options by it. */
export { variantLetter } from "@inspa/agents";

/** The edit the FakeAgent applies for a given variant index. */
export interface FakeEdit {
  /** Value written to the `data-inspa-edit` attribute. */
  marker: string;
  /** CSS value written to `style.backgroundColor`. */
  backgroundColor: string;
}

export function fakeEditFor(variant = 0, attempt = 1): FakeEdit {
  const marker = variantLetter(variant);
  // Retry (#444): attempt k > 1 shifts the palette by k-1 and names its own CSS variable, so the preview visibly changes.
  const k = Number.isInteger(attempt) && attempt > 1 ? attempt : 1;
  const fallback = FAKE_PALETTE[(variant + k - 1) % FAKE_PALETTE.length];
  const name = k > 1 ? `--inspa-fake-${marker}-${k}` : `--inspa-fake-${marker}`;
  return { marker, backgroundColor: `var(${name}, ${fallback})` };
}

/** Direction names the FakeAgent plans, by variant index (cycles, like `FAKE_PALETTE`). */
export const FAKE_DIRECTION_NAMES = [
  "Warm",
  "Cool",
  "Fresh",
  "Alert",
  "Soft",
] as const;

/**
 * The FakeAgent's deterministic plan (#188): for option `i`, the name
 * `FAKE_DIRECTION_NAMES[i % 5]` (with ` <k>` appended after the first cycle) and the
 * two changes its edit really makes, so the plan matches the result.
 */
export function fakePlanFor(n: number): VariantDirection[] {
  return Array.from({ length: n }, (_, i) => {
    const edit = fakeEditFor(i);
    const cycle = Math.floor(i / FAKE_DIRECTION_NAMES.length);
    const name = `${FAKE_DIRECTION_NAMES[i % FAKE_DIRECTION_NAMES.length]}${cycle ? ` ${cycle + 1}` : ""}`;
    return {
      name,
      changes: [
        `background ${edit.backgroundColor}`,
        `mark the element data-inspa-edit="${edit.marker}"`,
      ],
    };
  });
}

/** The FakeAgent's question when planning first (#736). */
export const FAKE_PLAN_QUESTION =
  "Should this apply only here, or to every screen that uses it?";

/**
 * The FakeAgent's deterministic plan for "Plan first" (#736): the two changes its edit really
 * makes, the target's file and component, its CSS variable, and one question.
 */
export function fakeEditPlanFor(req: EditPlanRequest): EditPlan {
  const edit = fakeEditFor(0);
  const t = req.context.target;
  const files = [
    t.file,
    ...(req.context.also ?? []).map((a) => a.target.file),
  ].filter((f, i, all) => all.indexOf(f) === i);
  const component = t.component ?? "the selected element";
  return {
    steps: [
      `Give ${component} a new background (${edit.backgroundColor})`,
      `Mark it data-inspa-edit="${edit.marker}" so the change is easy to find`,
    ],
    files,
    components: t.component ? [t.component] : [],
    tokens: ["--inspa-fake-a"],
    questions: [FAKE_PLAN_QUESTION],
  };
}

interface Attr {
  name: string;
  start: number;
  end: number;
  /** Raw value including quotes/braces, or undefined for a bare attribute. */
  value?: string;
}

const NAME_START = /[A-Za-z_$]/;
const NAME_CHAR = /[\w$.:-]/;

/** Index just past the string/template literal starting at `i` (which is a quote). */
function skipString(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === quote) return j + 1;
    j++;
  }
  throw new Error("Unterminated string in JSX tag");
}

/** Index just past the balanced `{...}` starting at `i`. Skips strings inside. */
function skipBraces(src: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipString(src, j);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return j + 1;
    }
    j++;
  }
  throw new Error("Unbalanced braces in JSX tag");
}

/** Parse the attributes of the opening tag whose name ends at `from`. */
function parseAttrs(src: string, from: number): Attr[] {
  const attrs: Attr[] = [];
  let i = from;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === ">" || (c === "/" && src[i + 1] === ">")) return attrs;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "{") {
      i = skipBraces(src, i); // {...spread}
      continue;
    }
    if (!NAME_START.test(c))
      throw new Error(`Unexpected ${JSON.stringify(c)} in JSX tag`);
    const start = i;
    while (i < src.length && NAME_CHAR.test(src[i] as string)) i++;
    const name = src.slice(start, i);
    let j = i;
    while (j < src.length && /\s/.test(src[j] as string)) j++;
    if (src[j] !== "=") {
      attrs.push({ name, start, end: i });
      continue;
    }
    j++;
    while (j < src.length && /\s/.test(src[j] as string)) j++;
    const valueStart = j;
    const v = src[j];
    if (v === '"' || v === "'") j = skipString(src, j);
    else if (v === "{") j = skipBraces(src, j);
    else throw new Error(`Unsupported value for attribute ${name}`);
    attrs.push({ name, start, end: j, value: src.slice(valueStart, j) });
    i = j;
  }
  throw new Error("Unterminated JSX opening tag");
}

/** Offset of the start of 1-based `line` (and optional 1-based `column`). */
function offsetOf(src: string, line: number, column?: number): number {
  let offset = 0;
  for (let l = 1; l < line; l++) {
    const nl = src.indexOf("\n", offset);
    if (nl === -1) throw new Error(`Line ${line} is past the end of the file`);
    offset = nl + 1;
  }
  return column && column > 1 ? offset + column - 1 : offset;
}

/**
 * A style value the FakeAgent wrote earlier: `{{ ...(old), key: "v", … }}` or
 * `{{ key: "v", … }}`. Only trusted on a tag that also has `data-inspa-edit`.
 */
const OUR_STYLE =
  /^\{\{ (?:\.\.\.\(([\s\S]*)\), )?((?:[A-Za-z]+: "[^"]*"(?:, )?)+) \}\}$/;
const OUR_ENTRY = /([A-Za-z]+): "([^"]*)"/g;

/** `padding-left` → `paddingLeft`. */
export function camelProp(prop: string): string {
  return prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Style lines in a prompt, the shape the design canvas writes (#190):
 * `- padding-left: var(--space-5) (token --space-5)` → `["paddingLeft", "var(--space-5)"]`.
 * Trailing `(token …)` / `(off-system)` notes are dropped. Other lines are ignored.
 */
export function parseFakeStyles(prompt: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const line of prompt.split(/\r?\n/)) {
    const m =
      /^- ([a-z][a-z-]*): (.+?)((?: \((?:token [^)]*|off-system)\))*)$/.exec(
        line.trim(),
      );
    if (!m || m[2]!.includes('"')) continue;
    out.push([camelProp(m[1]!), m[2]!.trim()]);
  }
  return out;
}

/**
 * Per-element style lines (#403): a design prompt has one block per element, headed
 * `<Tag> at <file>:<line>…:` and followed by its `- prop: value` lines. Keyed `file:line`.
 */
export function parseFakeBlocks(
  prompt: string,
): Map<string, Array<[string, string]>> {
  const out = new Map<string, Array<[string, string]>>();
  let key: string | null = null;
  for (const line of prompt.split(/\r?\n/)) {
    const head = /^<[^>\s]+> at (\S+?):(\d+)(?::\d+)?(?: \(.*\))?:$/.exec(
      line.trim(),
    );
    if (head) {
      key = `${head[1]}:${head[2]}`;
      if (!out.has(key)) out.set(key, []);
      continue;
    }
    if (!line.trim().startsWith("- ")) {
      if (line.trim()) key = null;
      continue;
    }
    if (key) out.get(key)!.push(...parseFakeStyles(line));
  }
  for (const [k, v] of out) if (!v.length) out.delete(k);
  return out;
}

/** State-specific style lines (#265): `- :hover background-color: var(--x) (token --x)` plus its `- :hover rule: …`. */
export interface FakeStateEdit {
  /** `hover`, `focus-visible`, `active`, `disabled`. */
  state: string;
  /** CSS properties (kebab-case) and values, in prompt order. */
  styles: Array<[string, string]>;
  /** The rule to edit, from `- :hover rule: <selector> in <file>`. */
  rule?: { selector: string; file: string };
}

/** The state lines of a design prompt (#265), one entry per state, in order of first appearance. */
export function parseFakeStateStyles(prompt: string): FakeStateEdit[] {
  const out: FakeStateEdit[] = [];
  const of = (state: string) => {
    let e = out.find((x) => x.state === state);
    if (!e) out.push((e = { state, styles: [] }));
    return e;
  };
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim();
    const rule = /^- :([a-z-]+) rule: (.+?) in (\S+)$/.exec(line);
    if (rule) {
      of(rule[1]!).rule = { selector: rule[2]!.trim(), file: rule[3]! };
      continue;
    }
    const m =
      /^- :([a-z-]+) ([a-z][a-z-]*): (.+?)((?: \((?:token [^)]*|off-system)\))*)$/.exec(
        line,
      );
    if (!m || m[2] === "rule" || /["{};]/.test(m[3]!)) continue;
    of(m[1]!).styles.push([m[2]!, m[3]!.trim()]);
  }
  return out.filter((e) => e.styles.length);
}

/**
 * Set declarations in the CSS rule whose selector list contains `selector` (#265):
 * `applyStateRule` (#453) — an existing declaration of the property is overridden
 * (`background-color` replaces a `background` shorthand), anything else appended, and a
 * missing rule is created after the element's resting rule (or at the end of the file).
 */
export function applyCssRule(
  css: string,
  selector: string,
  decls: Array<[string, string]>,
): string {
  return applyStateRule(css, selector, decls);
}

/**
 * Apply the FakeAgent edit to `source`: find the first JSX opening tag at or
 * after `line` (and `column`, if given), then
 *  1. set `data-inspa-edit="<letter>"` (added right after the tag name, or replaced), and
 *  2. set `style.backgroundColor` to `var(--inspa-fake-<letter>, <palette colour>)`,
 *     keeping any existing style object (`style={{ ...(old), backgroundColor: … }}`).
 * Re-applying replaces the previous fake edit instead of stacking it.
 *
 * With `styles` (from `parseFakeStyles`, the design canvas's `- prop: value`
 * lines) those entries are set instead of the background colour, merged into
 * the entries of an earlier fake edit (a shorthand like `padding` drops its
 * `paddingLeft`… entries).
 */
export function applyFakeEdit(
  source: string,
  target: { line: number; column?: number },
  variant = 0,
  styles: Array<[string, string]> = [],
  attempt = 1,
): {
  source: string;
  tag: string;
  edit: FakeEdit;
  entries: Array<[string, string]>;
} {
  const edit = fakeEditFor(variant, attempt);
  const lineStart = offsetOf(source, target.line, target.column);
  const lineEnd = source.indexOf("\n", lineStart);
  const re = /<([A-Za-z_$][\w$.:-]*)/g;
  re.lastIndex = lineStart;
  const m = re.exec(source);
  if (!m || (lineEnd !== -1 && m.index >= lineEnd)) {
    throw new Error(`No JSX opening tag found on line ${target.line}`);
  }
  const tag = m[1] as string;
  const nameEnd = m.index + m[0].length;
  const attrs = parseAttrs(source, nameEnd);

  const markerAttr = `data-inspa-edit="${edit.marker}"`;
  const changes: { start: number; end: number; text: string }[] = [];
  let insert = "";

  const marker = attrs.find((a) => a.name === "data-inspa-edit");
  if (marker)
    changes.push({ start: marker.start, end: marker.end, text: markerAttr });
  else insert += ` ${markerAttr}`;

  const style = attrs.find((a) => a.name === "style");
  const entries = new Map<string, string>();
  let inner = "";
  if (style?.value?.startsWith("{")) {
    inner = style.value.slice(1, -1).trim();
    const ours = marker ? OUR_STYLE.exec(style.value) : null;
    if (ours) {
      inner = (ours[1] ?? "").trim();
      for (const e of ours[2]!.matchAll(OUR_ENTRY)) entries.set(e[1]!, e[2]!);
    }
  }
  if (styles.length) {
    for (const [key, value] of styles) {
      for (const k of [...entries.keys()])
        if (
          k === key ||
          (k.startsWith(key) && /^[A-Z]/.test(k.slice(key.length)))
        )
          entries.delete(k);
      entries.set(key, value);
    }
  } else {
    entries.set("backgroundColor", edit.backgroundColor);
  }
  const body = [...entries].map(([k, v]) => `${k}: "${v}"`).join(", ");
  const text = inner
    ? `style={{ ...(${inner}), ${body} }}`
    : `style={{ ${body} }}`;
  if (!style) insert += ` ${text}`;
  else changes.push({ start: style.start, end: style.end, text });
  if (insert) changes.push({ start: nameEnd, end: nameEnd, text: insert });

  let out = source;
  for (const c of changes.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, c.start) + c.text + out.slice(c.end);
  }
  return { source: out, tag, edit, entries: [...entries] };
}

/**
 * {@link applyFakeEdit} for a plain HTML file (an HTML take, DX-14 #1601): the same marker and background colour, as
 * HTML attributes (`data-inspa-edit="B" style="…; background-color: var(--inspa-fake-B, …)"`), never JSX. `styles` are
 * set as CSS declarations (`backgroundColor` → `background-color`). Re-applying replaces the previous fake edit.
 */
export function applyFakeHtmlEdit(
  source: string,
  target: { line: number; column?: number },
  variant = 0,
  styles: Array<[string, string]> = [],
  attempt = 1,
): { source: string; tag: string; edit: FakeEdit } {
  const edit = fakeEditFor(variant, attempt);
  const re =
    /<([A-Za-z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  re.lastIndex = offsetOf(source, target.line, target.column);
  const m = re.exec(source);
  if (!m) throw new Error(`No HTML opening tag found from line ${target.line}`);
  const tag = m[1]!;
  let attrs = m[2] ?? "";
  const css = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const ours = styles.length
    ? styles.map(([k, v]) => [css(k), v] as const)
    : ([["background-color", edit.backgroundColor]] as const);
  const styleRe = /\sstyle\s*=\s*"([^"]*)"/i;
  const old = styleRe.exec(attrs)?.[1] ?? "";
  // Keep the element's own declarations, drop any the fake edit set before or sets now.
  const keep = old
    .split(";")
    .map((d) => d.trim())
    .filter(
      (d) =>
        d &&
        !ours.some(([k]) => d.toLowerCase().startsWith(`${k}:`)) &&
        !/var\(--inspa-fake-/.test(d),
    );
  const style = ` style="${[...keep, ...ours.map(([k, v]) => `${k}: ${v}`)].join("; ")}"`;
  attrs = styleRe.test(attrs)
    ? attrs.replace(styleRe, style)
    : `${attrs}${style}`;
  const marker = ` data-inspa-edit="${edit.marker}"`;
  attrs = /\sdata-inspa-edit\s*=\s*"[^"]*"/.test(attrs)
    ? attrs.replace(/\sdata-inspa-edit\s*=\s*"[^"]*"/, marker)
    : `${marker}${attrs}`;
  const open = `<${tag}${attrs}${m[3] ? " /" : ""}>`;
  return {
    source:
      source.slice(0, m.index) + open + source.slice(m.index + m[0].length),
    tag,
    edit,
  };
}

/**
 * Set `name="value"` on the first JSX opening tag at or after `target` (#296: the
 * FakeAgent's stand-in for "use this asset here"), replacing an earlier value.
 */
export function setFakeAttr(
  source: string,
  target: { line: number; column?: number },
  name: string,
  value: string,
): string {
  const start = offsetOf(source, target.line, target.column);
  const re = /<([A-Za-z_$][\w$.:-]*)/g;
  re.lastIndex = start;
  const m = re.exec(source);
  if (!m) throw new Error(`No JSX opening tag found on line ${target.line}`);
  const nameEnd = m.index + m[0].length;
  const attr = `${name}="${value.replace(/"/g, "&quot;")}"`;
  const existing = parseAttrs(source, nameEnd).find((a) => a.name === name);
  if (existing)
    return source.slice(0, existing.start) + attr + source.slice(existing.end);
  return source.slice(0, nameEnd) + ` ${attr}` + source.slice(nameEnd);
}

/**
 * The FakeAgent's deterministic headline (#334): `<base>`, prefixed with the direction's
 * name for an option ("Warm: new background colour on the selected element") and
 * "+N more" for a multi-select. Never names a file or a CSS property.
 */
export function fakeHeadline(task: EditTask, base: string): string {
  const more = task.context.also?.length
    ? ` (+${task.context.also.length} more)`
    : "";
  if (!task.direction) return `${base}${more}`;
  return `${task.direction.name}: ${base.charAt(0).toLowerCase()}${base.slice(1)}${more}`;
}

/**
 * The fixed small usage every FakeAgent run reports (#995), so tests and e2e can assert on it.
 * A copy per run, so callers can't change it for the next one.
 */
export const FAKE_USAGE: Readonly<AgentUsage> = Object.freeze({
  provider: "fake",
  model: "fake",
  inputTokens: 100,
  outputTokens: 20,
  costUsd: 0.001,
});

/** How often a held FakeAgent looks for its hold file. */
const FAKE_HOLD_POLL_MS = 50;
/** How long a held FakeAgent waits for its hold file before the edit fails. */
export const FAKE_HOLD_TIMEOUT_MS = 120_000;

/**
 * Wait until `file` exists (the FakeAgent's hold, `INSPA_FAKE_HOLD_FILE`), looking every
 * `FAKE_HOLD_POLL_MS`. Like the delay, an abort ends the wait at once (the caller then throws the
 * AbortError). Rejects when the file still isn't there after `timeoutMs`.
 */
function waitForHoldFile(
  file: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let t: ReturnType<typeof setTimeout> | undefined;
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    function check() {
      if (existsSync(file)) return done();
      if (Date.now() >= deadline) {
        signal?.removeEventListener("abort", done);
        const waited =
          timeoutMs >= 1000
            ? `${Math.round(timeoutMs / 1000)} s`
            : `${timeoutMs} ms`;
        return reject(
          new Error(
            `FakeAgent: still held after ${waited}: the hold file ${file} was never created (INSPA_FAKE_HOLD_FILE; create the file to let the edit go on)`,
          ),
        );
      }
      t = setTimeout(check, FAKE_HOLD_POLL_MS);
    }
    signal?.addEventListener("abort", done, { once: true });
    check();
  });
}

/**
 * The ways a FakeAgent run can be made to fail (#1509), named in its fail file (`INSPA_FAKE_FAIL_FILE`).
 * The first four throw what a real adapter reports, classified by `toAgentError` like a real one
 * (`AgentErrorKind` plus the fix); `timeout` and `crash` throw an unclassified error; `no-change`
 * finishes without touching a file.
 */
export const FAKE_FAIL_MODES = [
  "auth",
  "not-installed",
  "rate-limited",
  "model-unavailable",
  "timeout",
  "crash",
  "no-change",
] as const;
export type FakeFailMode = (typeof FAKE_FAIL_MODES)[number];

/** What a real adapter says for each classified failure: the text `classifyAgentError` reads. */
const FAKE_FAIL_TEXT: Record<
  Exclude<FakeFailMode, "timeout" | "crash" | "no-change">,
  string
> = {
  auth: "Not logged in. Please run /login",
  "not-installed": "Claude Code executable not found",
  "rate-limited": "429 Too Many Requests: rate limit reached",
  "model-unavailable":
    "There's an issue with the selected model (fake-model). It may not exist or you may not have access to it.",
};

/** The mode named in `file` (its trimmed text), or undefined when the file is missing or empty. An unknown word throws. */
async function readFailMode(file: string): Promise<FakeFailMode | undefined> {
  let text: string;
  try {
    text = (await readFile(file, "utf8")).trim();
  } catch {
    return undefined;
  }
  if (!text) return undefined;
  if (!(FAKE_FAIL_MODES as readonly string[]).includes(text)) {
    throw new Error(
      `FakeAgent: unknown failure ${JSON.stringify(text)} in ${file} (INSPA_FAKE_FAIL_FILE); expected one of: ${FAKE_FAIL_MODES.join(", ")}`,
    );
  }
  return text as FakeFailMode;
}

/**
 * A screen run (#1138): its target is the page component's declaration (`function ProjectsPage() {`), which is no JSX
 * tag. Like a real agent, the fake edits the screen's first JSX element after it (deterministically: the first line at
 * or after the target with an opening tag). Any other task is given back as it is.
 */
export function fakeScreenTask(task: EditTask, cwd: string): EditTask {
  const screen = task.context.screen;
  const target = task.context.target;
  if (!screen || target.file !== screen.page.file) return task;
  let lines: string[];
  try {
    lines = readFileSync(resolveInside(cwd, target.file).abs, "utf8").split(
      "\n",
    );
  } catch {
    return task;
  }
  for (let i = Math.max(0, target.line - 1); i < lines.length; i++) {
    if (/<[A-Za-z_$][\w$.:-]*/.test(lines[i]!)) {
      if (i === target.line - 1) return task;
      return {
        ...task,
        context: {
          ...task.context,
          target: { file: target.file, line: i + 1 },
        },
      };
    }
  }
  return task;
}

/** In a prompt, makes the FakeAgent's scoped run ask for a wider search (#1370), for tests. */
export const FAKE_WIDER_HINT = "fake:wider";

/**
 * In a prompt, `fake:stuck:<file>` makes the FakeAgent's scoped run on an element of that file ask
 * for a wider search, for tests (#1367): in a parallel multi-select only that file's call fails.
 */
export const FAKE_STUCK_HINT = "fake:stuck:";

/** The files a prompt names with `FAKE_STUCK_HINT`. */
export function fakeStuckFiles(prompt: string): string[] {
  return [...prompt.matchAll(/fake:stuck:([^\s,;]+)/g)].map((m) => m[1]!);
}

/**
 * In a prompt, `fake:try:<Tool>[:<path>]` makes the FakeAgent try that tool call before it edits (#240), through
 * the same guard as Claude's (`checkToolUse`, with the task's `sandbox`), so tests can drive the guest sandbox:
 * `fake:try:Read:.env` in a guest's run is refused. An allowed Read really reads the file (its text goes nowhere);
 * other allowed calls are only reported. Every try is a `tool` event, and a refused one says "refused".
 */
export const FAKE_TRY_HINT = "fake:try:";

/** The tool calls a prompt asks the FakeAgent to try with `FAKE_TRY_HINT`, in order. */
export function fakeToolTries(
  prompt: string,
): Array<{ tool: string; path?: string }> {
  return [...prompt.matchAll(/fake:try:([A-Za-z_]+)(?::([^\s,;]+))?/g)].map(
    (m) => ({ tool: m[1]!, ...(m[2] ? { path: m[2] } : {}) }),
  );
}

/** #240: throw when a guest's run may not write `file` (the check Claude's guard runs on an Edit). */
function fakeGuestWrite(task: EditTask, cwd: string, file: string): void {
  if (task.sandbox !== "guest") return;
  const decision = checkToolUse(
    "Edit",
    { file_path: file },
    cwd,
    undefined,
    undefined,
    task.sandbox,
  );
  if (decision.behavior === "deny")
    throw new Error(`FakeAgent: ${decision.message}`);
}

/** The input a Claude tool call of `tool` on `path` carries: `file_path` for the file tools, `path` for search. */
function fakeToolInput(
  tool: string,
  path: string | undefined,
): Record<string, unknown> {
  if (path === undefined) return {};
  return ["Glob", "Grep", "LS"].includes(tool) ? { path } : { file_path: path };
}

export interface FakeAgentOptions {
  /** Artificial delay before editing, to make progress UI visible in demos. Default 0. */
  delayMs?: number;
  /**
   * Hold before editing until this file exists, so a test decides when the edit goes on instead of a
   * clock: assert on the running edit, then create the file. Every run of this agent waits on the same
   * file; delete it to hold the next run again. Use an absolute path: a relative one is resolved against
   * the process's working directory, not the project or the option's worktree. Stop ends the hold at once.
   */
  holdFile?: string;
  /** How long to wait for `holdFile` before the edit fails with a message that names it. Default `FAKE_HOLD_TIMEOUT_MS` (120 s). */
  holdTimeoutMs?: number;
  /**
   * Fail on demand (#1509): while this file exists and names one of `FAKE_FAIL_MODES`, every run fails that way
   * before it writes anything. Delete the file (or empty it) and the next run edits as usual, so a test
   * can fail an edit and then let its retry succeed. Use an absolute path, like `holdFile`.
   */
  failFile?: string;
  /** The model it was asked for (#524). Ignored, only recorded (`model`) and reported in a status event, for tests. */
  model?: string;
  /**
   * How it finds the element to edit (#1592). `snippet` (the default), like a real agent: by the
   * source it was shown, wherever that line is in the file now (`locateShown`). The others are
   * agents that get it wrong, to prove Inspa refuses their result when the file changed under
   * them: `line` edits whatever is at the line number it was told; `child` edits the first element
   * inside the selected one; `elsewhere` leaves the element alone and adds a line at the end of its file.
   * `fake:by-line`, `fake:child` or `fake:elsewhere` in the prompt does the same for one run.
   */
  locate?: FakeLocate;
  /**
   * A rewrite from an earlier read (#1592): it reads the files when the run starts, before any delay
   * or hold, and later writes each whole file from that text, so a save made in between is wiped out.
   * `fake:stale` in the prompt does the same for one run.
   */
  stale?: boolean;
  /**
   * Never says what it is about to write (#1592, no `RunOptions.beforeWrite` call), like an adapter
   * that only reports a write after it happened. `fake:silent` in the prompt does the same for one run.
   */
  silent?: boolean;
  /**
   * Says it is about to write a file, but not what it will write (#1780: no `expect`), like an adapter
   * that cannot tell. `fake:blind` in the prompt does the same for one run.
   */
  blind?: boolean;
}

export const FAKE_LOCATE_MODES = [
  "snippet",
  "line",
  "child",
  "elsewhere",
] as const;
export type FakeLocate = (typeof FAKE_LOCATE_MODES)[number];

/** How one run misbehaves (#1592): the agent's options, overridden by `fake:<word>` hints in the prompt. */
export function fakeConduct(
  prompt: string,
  options: Pick<FakeAgentOptions, "locate" | "stale" | "silent" | "blind"> = {},
): Required<Pick<FakeAgentOptions, "locate" | "stale" | "silent" | "blind">> {
  const has = (word: string) =>
    new RegExp(`(^|[^\\w:])fake:${word}(?![\\w-])`).test(prompt);
  const locate: FakeLocate = has("by-line")
    ? "line"
    : has("child")
      ? "child"
      : has("elsewhere")
        ? "elsewhere"
        : (options.locate ?? "snippet");
  return {
    locate,
    stale: has("stale") || !!options.stale,
    silent: has("silent") || !!options.silent,
    blind: has("blind") || !!options.blind,
  };
}

/**
 * In a prompt, makes the FakeAgent also add a sort to the selected element's file (#239): a behaviour change,
 * so tests can see a step flagged "Behaviour change" next to its usual (visual) edit.
 */
export const FAKE_SORT_HINT = "fake:sort";

/** The sort a `fake:sort` run adds at the end of the file: valid JS and TS, and never called, so the app still renders. */
export function fakeSortLine(file: string): string {
  const typed = /\.[cm]?tsx?$/i.test(file)
    ? ": Array<{ overdue?: boolean }>"
    : "";
  return `const fakeOverdueFirst = (rows${typed}) => [...rows].sort((a, b) => Number(!!b.overdue) - Number(!!a.overdue));`;
}

/**
 * The check pass's type check (#1143, QH-1): in a prompt, makes the FakeAgent also add a type error to the selected
 * element's file when it is TypeScript ({@link FAKE_TYPE_ERROR_LINE}). Vite strips types, so the app still renders; the
 * check pass's retry takes the line out again (unless `fake:stubborn`).
 */
export const FAKE_TYPE_ERROR_HINT = "fake:type-error";

/** The line a `fake:type-error` run adds: a string where a number is declared (TS2322). */
export const FAKE_TYPE_ERROR_LINE = 'const fakeTypeError: number = "inspa";';

/**
 * Ask first (#848): in a prompt, makes the FakeAgent also add {@link FAKE_DEP_NAME} to the project's `package.json`
 * dependencies (creating the file when there is none), so tests can see a step or a pick held for a new dependency.
 */
export const FAKE_DEP_HINT = "fake:dep";

/** The package a `fake:dep` run adds. Never installed or imported, so the app still runs. */
export const FAKE_DEP_NAME = "inspa-fake-dep";

/** `package.json`'s text with {@link FAKE_DEP_NAME} in its dependencies; `null` when it is there or the text is not JSON. */
export function withFakeDep(text: string | null): string | null {
  let pkg: Record<string, unknown>;
  try {
    pkg = text === null ? {} : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return null;
  const deps =
    pkg["dependencies"] && typeof pkg["dependencies"] === "object"
      ? (pkg["dependencies"] as Record<string, unknown>)
      : {};
  if (FAKE_DEP_NAME in deps) return null;
  return `${JSON.stringify({ ...pkg, dependencies: { ...deps, [FAKE_DEP_NAME]: "1.0.0" } }, null, 2)}\n`;
}

/**
 * The check pass (#444): in a prompt, makes the FakeAgent ignore the findings it is sent back with, so its retry writes
 * the same values again and the step lands marked. Without it, a retry uses the token each finding suggests.
 */
export const FAKE_STUBBORN_HINT = "fake:stubborn";

/**
 * The check pass's retry (#444): the style entries with every value a finding names replaced by the token it suggests
 * (`#d92d20` → `var(--color-danger)`). A finding with no suggestion is left as it is, so that step still fails.
 */
export function fakeCheckFix(
  styles: Array<[string, string]>,
  findings: ReadonlyArray<{ value?: string; suggestion?: string }>,
): Array<[string, string]> {
  const fixes = findings.filter(
    (f): f is { value: string; suggestion: string } =>
      !!f.value && !!f.suggestion,
  );
  return styles.map(([k, v]) => {
    const fix = fixes.find((f) => v.includes(f.value));
    return fix
      ? [
          k,
          `var(${fix.suggestion.startsWith("--") ? fix.suggestion : `--${fix.suggestion}`})`,
        ]
      : [k, v];
  });
}

/** The line added by a FakeAgent that changes something other than the element (`locate: "elsewhere"`). */
export const FAKE_ELSEWHERE_LINE =
  "// FakeAgent: a change that is not on the selected element";

/** Where the first element inside the one at `target` starts (`locate: "child"`); the element itself when it has none. */
function firstChild(
  source: string,
  target: { line: number; column?: number },
): { line: number; column: number } | undefined {
  const from = offsetOf(source, target.line, target.column);
  const open = /<([A-Za-z_$][\w$.:-]*)/g;
  open.lastIndex = from;
  const own = open.exec(source);
  if (!own) return undefined;
  const nameEnd = own.index + own[0].length;
  const tagEnd = source.indexOf(
    ">",
    parseAttrs(source, nameEnd).at(-1)?.end ?? nameEnd,
  );
  if (tagEnd < 0 || source[tagEnd - 1] === "/") return undefined;
  open.lastIndex = tagEnd;
  const child = open.exec(source);
  if (!child) return undefined;
  const before = source.slice(0, child.index);
  const line = before.split("\n").length;
  return { line, column: child.index - before.lastIndexOf("\n") };
}

/**
 * Where the element the FakeAgent was shown is in `source` now (#1592), as a real agent finds it:
 * by its source, not by its line number. `shown` is the source around the element as the context
 * gave it, starting at line `startLine`; `line` is the element's line then (all 1-based).
 * The line of the file that reads the same as the element's and has the most of the shown lines
 * around it (ties: the nearest to the told line, so the told line itself when nothing moved). When no line
 * of the file reads the same, or nothing was shown, the told line, as an agent with nothing else
 * to go by would.
 */
export function locateShown(
  source: string,
  line: number,
  shown: string | undefined,
  startLine = 1,
): number {
  if (shown === undefined) return line;
  const snippet = shown.split(/\r?\n/);
  const at = line - startLine;
  const want = snippet[at];
  if (want === undefined || !want.trim()) return line;
  const lines = source.split(/\r?\n/);
  let best = line;
  let bestScore = -1;
  lines.forEach((text, i) => {
    if (text !== want) return;
    let score = 0;
    for (let k = 0; k < snippet.length; k++)
      if (k !== at && snippet[k] === lines[i + k - at]) score++;
    if (
      score > bestScore ||
      (score === bestScore && Math.abs(i + 1 - line) < Math.abs(best - line))
    ) {
      best = i + 1;
      bestScore = score;
    }
  });
  return best;
}

export class FakeAgent implements AgentAdapter {
  readonly name = "fake";
  constructor(private readonly options: FakeAgentOptions = {}) {}

  /** The model it was asked for (#524), recorded for tests; the fake agent ignores it. */
  get model(): string | undefined {
    return this.options.model;
  }

  /**
   * Scoped mode (#1370): like the real adapters, the result says which mode the task ran in
   * (`scoped` for a one-file edit, else `open`). With `FAKE_WIDER_HINT` in the prompt, the scoped
   * run asks for a wider search, so the edit is made by the open retry (`widened`).
   */
  async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    throwIfAborted(opts.signal);
    assertKnownSandbox("FakeAgent", task.sandbox);
    // DA-4: "Generate sample data" (fake-fixtures.ts): writes fixtures from the brief's shapes instead of editing JSX.
    const brief = parseFixturesBrief(task.prompt);
    if (brief) {
      const changedFiles = writeFakeFixtures(brief, opts.cwd, (f) =>
        opts.beforeWrite?.(f),
      );
      for (const file of changedFiles)
        opts.onEvent?.({
          type: "file-changed",
          message: `Wrote ${file}`,
          file,
        });
      return {
        changedFiles: changedFiles.sort(),
        summary: `FakeAgent wrote ${changedFiles.length} fixture files (pass ${brief.pass})`,
        usage: { ...FAKE_USAGE },
        mode: "open",
        announced: true,
      };
    }
    const result = await this.runModes(task, opts);
    // #1592: every write was announced first, unless this run plays an adapter that cannot.
    return {
      ...result,
      announced: !fakeConduct(task.prompt, this.options).silent,
    };
  }

  private runModes(task: EditTask, opts: RunOptions): Promise<EditResult> {
    return runWithModes(task, opts, async (attempt) => {
      // Open run (#1133): planned first (`planOpen`), then scoped to the plan; FAKE_WIDER_HINT asks to write outside it.
      if (task.openRun) {
        if (
          attempt.mode === "scoped" &&
          task.prompt.includes(FAKE_WIDER_HINT)
        ) {
          return {
            changedFiles: [],
            summary: `${WIDER_MARKER}: a file outside the plan (${FAKE_WIDER_HINT} in the prompt)`,
            usage: { ...FAKE_USAGE },
          };
        }
        // OP-5 (#1448): held (and delayed) like any other edit, after its plan and before it writes.
        await this.wait(opts);
        return fakeOpenEdit(task, opts, { ...FAKE_USAGE });
      }
      const stuck = fakeStuckFiles(task.prompt).includes(
        task.context.target.file,
      );
      if (
        attempt.mode === "scoped" &&
        (stuck || task.prompt.includes(FAKE_WIDER_HINT))
      ) {
        (opts.onEvent ?? (() => {}))({
          type: "status",
          message: `FakeAgent: scoped to ${attempt.files?.join(", ")}, asking for a wider search`,
        });
        const hint = stuck
          ? `${FAKE_STUCK_HINT}${task.context.target.file}`
          : FAKE_WIDER_HINT;
        return {
          changedFiles: [],
          summary: `${WIDER_MARKER}: another file (${hint} in the prompt)`,
          usage: { ...FAKE_USAGE },
        };
      }
      return this.edit(fakeScreenTask(task, opts.cwd), opts);
    });
  }

  /**
   * The delay (`INSPA_FAKE_DELAY_MS`) and the hold (`INSPA_FAKE_HOLD_FILE`) every edit waits through before it writes,
   * an open run's included (OP-5, #1448). Stop (#256) ends either at once.
   */
  private async wait(opts: RunOptions): Promise<void> {
    if (this.options.delayMs) {
      await new Promise<void>((r) => {
        const t = setTimeout(done, this.options.delayMs);
        function done() {
          clearTimeout(t);
          opts.signal?.removeEventListener("abort", done);
          r();
        }
        opts.signal?.addEventListener("abort", done, { once: true });
      });
      throwIfAborted(opts.signal);
    }
    if (this.options.holdFile) {
      // Held until the test creates the file.
      await waitForHoldFile(
        this.options.holdFile,
        this.options.holdTimeoutMs ?? FAKE_HOLD_TIMEOUT_MS,
        opts.signal,
      );
      throwIfAborted(opts.signal);
    }
  }

  private async edit(task: EditTask, opts: RunOptions): Promise<EditResult> {
    const { target } = task.context;
    const emit = opts.onEvent ?? (() => {});
    throwIfAborted(opts.signal);
    // #1592: how this run finds its element, and whether it says what it writes.
    const conduct = fakeConduct(task.prompt, this.options);
    /** #1592: say what it is about to write, and (#1780) what it will leave there, unless told not to. */
    const announce = (file: string, text: string) => {
      fakeGuestWrite(task, opts.cwd, file); // #240: its own writes pass a guest's sandbox too
      if (conduct.silent) return;
      if (conduct.blind) opts.beforeWrite?.(file);
      else opts.beforeWrite?.(file, { text });
    };
    /** #1780: its write is over (it has no hooks: nothing goes on changing the file after it). */
    const wrote = (file: string) => {
      if (!conduct.silent && !conduct.blind) opts.afterWrite?.(file);
    };
    // A rewrite from an earlier read: the files as they are now, before the delay and the hold.
    const early = new Map<string, string>();
    if (conduct.stale) {
      for (const t of [
        target,
        ...(task.context.also ?? []).map((a) => a.target),
      ]) {
        const { abs } = resolveInside(opts.cwd, t.file);
        if (!early.has(abs)) early.set(abs, await readFile(abs, "utf8"));
      }
    }
    emit({
      type: "status",
      message: `FakeAgent: editing ${target.file}:${target.line}`,
    });
    // RN-6: a prompt with `ask: <question>` makes the agent call ask_designer and wait before it edits anything.
    const asked = /\bask:\s*([^\n]+)/i.exec(task.prompt)?.[1]?.trim();
    if (asked && opts.ask) {
      const answer = await opts.ask({
        text: asked,
        quickAnswers: ["Yes", "No"],
        target: `${target.file}:${target.line}`,
      });
      emit({
        type: "status",
        message: `FakeAgent: the designer answered "${answer}"`,
      });
      throwIfAborted(opts.signal);
    }
    // #1701: the marks of a run's start, so the timings table and the measurement harness can be tried without a real agent.
    sendMark(opts, { type: "prompt", chars: task.prompt.length });
    sendMark(opts, { type: "ready" }); // no session and no turn: there is no process to keep alive
    if (this.options.model)
      emit({
        type: "status",
        message: `FakeAgent: asked for model ${this.options.model} (ignored)`,
      });
    if (task.images?.length) {
      emit({
        type: "status",
        message: `FakeAgent: received ${task.images.length} image${task.images.length === 1 ? "" : "s"}`,
      });
    }
    await this.wait(opts);
    sendMark(opts, { type: "first-output" }); // after the delay and the hold: they stand in for the model's first answer
    if (this.options.failFile) {
      const mode = await readFailMode(this.options.failFile);
      throwIfAborted(opts.signal);
      if (mode === "no-change") {
        const summary =
          "FakeAgent changed nothing (no-change in INSPA_FAKE_FAIL_FILE)";
        emit({ type: "status", message: summary });
        return { changedFiles: [], summary, usage: { ...FAKE_USAGE } };
      }
      if (mode === "timeout")
        throw new Error("FakeAgent edit timed out after 0s; stopped it.");
      if (mode === "crash") throw new Error("FakeAgent exited with code 1");
      if (mode) throw toAgentError("claude", new Error(FAKE_FAIL_TEXT[mode]));
    }
    // #240: tool calls the prompt asks it to try, decided by the same guard as a Claude run (a guest's sandbox included).
    const tried: string[] = [];
    for (const { tool, path } of fakeToolTries(task.prompt)) {
      const label = path ? `${tool} ${path}` : tool;
      const decision = checkToolUse(
        tool,
        fakeToolInput(tool, path),
        opts.cwd,
        undefined,
        undefined,
        task.sandbox,
      );
      if (decision.behavior === "deny") {
        emit({
          type: "tool",
          tool,
          message: `${label}: refused. ${decision.message}`,
        });
        tried.push(`refused ${label}`);
        continue;
      }
      if (tool === "Read" && path)
        await readFile(resolveInside(opts.cwd, path).abs, "utf8");
      emit({ type: "tool", tool, message: label });
      tried.push(label);
    }
    throwIfAborted(opts.signal);
    // Add variant (#455): the union member and a copy of the base variant's rules, nothing else.
    const addVariant = parseAddVariant(task.prompt);
    if (addVariant) return this.addVariant(task, addVariant, opts);
    // Multi-select (#257): the same edit on every selected element, each file read and written once.
    const targets = [target, ...(task.context.also ?? []).map((a) => a.target)];
    let styles = parseFakeStyles(task.prompt);
    // The check pass's retry (#444): the values it was sent back over become the tokens the findings suggest.
    const checkFixed =
      !!task.check?.findings.length &&
      !task.prompt.includes(FAKE_STUBBORN_HINT);
    if (checkFixed)
      styles = fakeCheckFix(
        styles.length
          ? styles
          : [
              [
                "backgroundColor",
                fakeEditFor(task.variant ?? 0, task.attempt ?? 1)
                  .backgroundColor,
              ],
            ],
        task.check!.findings,
      );
    // States (#265): `- :hover …` lines go into the named CSS rule, not the JSX.
    const stateEdits = parseFakeStateStyles(task.prompt);
    const stateDone: string[] = [];
    const changed: string[] = [];
    for (const se of stateEdits) {
      if (!se.rule)
        throw new Error(`FakeAgent: no CSS rule given for :${se.state}`);
      const { abs, rel } = resolveInside(opts.cwd, se.rule.file);
      const css = await readFile(abs, "utf8");
      throwIfAborted(opts.signal);
      const ruled = applyCssRule(css, se.rule.selector, se.styles);
      announce(abs, ruled);
      await writeFileAtomic(abs, ruled, "utf8");
      wrote(abs);
      if (!changed.includes(rel)) changed.push(rel);
      emit({ type: "file-changed", message: `Edited ${rel}`, file: rel });
      stateDone.push(
        `${se.styles.map(([k, v]) => `${k} ${v}`).join(", ")} in ${se.rule.selector} (${rel})`,
      );
    }
    // Breakpoint scope (#395): `- @media (max-width: …) …` lines go into that @media block of the named stylesheet.
    const mediaEdits = parseMediaStyles(task.prompt);
    for (const me of mediaEdits) {
      if (!me.rule)
        throw new Error(`FakeAgent: no CSS rule given for @media ${me.query}`);
      const { abs, rel } = resolveInside(opts.cwd, me.rule.file);
      const css = await readFile(abs, "utf8");
      throwIfAborted(opts.signal);
      const ruled = applyMediaRule(css, me.query, me.rule.selector, me.styles);
      announce(abs, ruled);
      await writeFileAtomic(abs, ruled, "utf8");
      wrote(abs);
      if (!changed.includes(rel)) changed.push(rel);
      emit({ type: "file-changed", message: `Edited ${rel}`, file: rel });
      stateDone.push(
        `${me.styles.map(([k, v]) => `${k} ${v}`).join(", ")} in ${me.rule.selector} at @media ${me.query} (${rel})`,
      );
    }
    if ((stateEdits.length || mediaEdits.length) && !styles.length) {
      const summary = `FakeAgent set ${stateDone.join("; ")}${tried.length ? ` (tools: ${tried.join(", ")})` : ""}`;
      emit({ type: "status", message: summary });
      const base = stateEdits.length
        ? `New ${stateEdits.map((e) => e.state).join(" and ")} style`
        : `Restyled the selected element at ${mediaEdits.map((e) => e.query).join(" and ")}`;
      return {
        changedFiles: [...changed].sort(),
        summary,
        headline: fakeHeadline(task, base),
        usage: { ...FAKE_USAGE },
      };
    }
    // #403: when every target has its own block, each gets its own lines (the page audit's Snap all).
    const blocks = parseFakeBlocks(task.prompt);
    const own =
      targets.length > 1 &&
      targets.every((t) => blocks.has(`${t.file}:${t.line}`));
    const byFile = new Map<string, typeof targets>();
    for (const t of targets)
      byFile.set(t.file, [...(byFile.get(t.file) ?? []), t]);
    const done: string[] = [];
    const sorts = new RegExp(`(^|[^\\w:])${FAKE_SORT_HINT}(?![\\w-])`).test(
      task.prompt,
    );
    // #1143: `fake:type-error` adds a type error to a TypeScript target's file; the check's retry takes it out.
    const typeErrs = new RegExp(
      `(^|[^\\w:])${FAKE_TYPE_ERROR_HINT}(?![\\w-])`,
    ).test(task.prompt);
    let first: { tag: string; edit: FakeEdit } | undefined;
    // What each target was shown as (#1592): the source around it, from its context.
    const shownOf = new Map<
      unknown,
      { source?: string | undefined; startLine?: number | undefined }
    >([
      [
        target,
        {
          source: task.context.surroundingSource,
          startLine: task.context.surroundingStartLine,
        },
      ],
      ...(task.context.also ?? []).map(
        (
          a,
        ): [
          unknown,
          { source?: string | undefined; startLine?: number | undefined },
        ] => [
          a.target,
          { source: a.surroundingSource, startLine: a.surroundingStartLine },
        ],
      ),
    ]);
    for (const [file, list] of byFile) {
      const { abs, rel } = resolveInside(opts.cwd, file);
      let source = early.get(abs) ?? (await readFile(abs, "utf8"));
      // Where each element is now: by the source it was shown (`snippet`), or the line it was told; `child`: the first element inside it.
      const placed = list.map((t) => {
        const shown = shownOf.get(t);
        const line =
          conduct.locate === "line"
            ? t.line
            : locateShown(source, t.line, shown?.source, shown?.startLine);
        const self = line === t.line ? t : { ...t, line };
        return {
          t,
          at:
            conduct.locate === "child"
              ? { ...self, ...(firstChild(source, self) ?? {}) }
              : self,
        };
      });
      // Bottom-up, so an earlier edit never moves a later target's column.
      for (const { t, at } of placed.sort(
        (a, b) =>
          b.at.line - a.at.line || (b.at.column ?? 0) - (a.at.column ?? 0),
      )) {
        if (conduct.locate === "elsewhere") {
          if (!source.includes(FAKE_ELSEWHERE_LINE))
            source = `${source}${source.endsWith("\n") ? "" : "\n"}${FAKE_ELSEWHERE_LINE}\n`;
          if (t === target)
            first = {
              tag: "nothing",
              edit: fakeEditFor(task.variant ?? 0, task.attempt ?? 1),
            };
          done.push(`${rel}:${t.line}`);
          continue;
        }
        // An HTML file (an HTML take, DX-14) gets HTML attributes, never JSX.
        const r = (/\.html?$/i.test(rel) ? applyFakeHtmlEdit : applyFakeEdit)(
          source,
          at,
          task.variant ?? 0,
          own ? blocks.get(`${t.file}:${t.line}`)! : styles,
          task.attempt ?? 1,
        );
        source = r.source;
        if (t === target && task.asset)
          source = setFakeAttr(source, at, "data-inspa-asset", task.asset.path);
        if (t === target) first = { tag: r.tag, edit: r.edit };
        done.push(`${rel}:${t.line}`);
      }
      // #239: `fake:sort` also adds logic to the selected element's file, once.
      if (sorts && file === target.file) {
        const line = fakeSortLine(rel);
        if (!source.includes(line))
          source = `${source}${source.endsWith("\n") ? "" : "\n"}${line}\n`;
      }
      if (typeErrs && file === target.file && /\.[cm]?tsx?$/i.test(rel)) {
        const has = source.includes(FAKE_TYPE_ERROR_LINE);
        if (checkFixed && has)
          source = source
            .replace(`${FAKE_TYPE_ERROR_LINE}\n`, "")
            .replace(FAKE_TYPE_ERROR_LINE, "");
        else if (!checkFixed && !has)
          source = `${source}${source.endsWith("\n") ? "" : "\n"}${FAKE_TYPE_ERROR_LINE}\n`;
      }
      throwIfAborted(opts.signal);
      announce(abs, source);
      await writeFileAtomic(abs, source, "utf8");
      wrote(abs);
      if (!changed.includes(rel)) changed.push(rel);
      emit({ type: "file-changed", message: `Edited ${rel}`, file: rel });
    }
    // #848: `fake:dep` also adds a dependency to the project's package.json, once.
    if (new RegExp(`(^|[^\\w:])${FAKE_DEP_HINT}(?![\\w-])`).test(task.prompt)) {
      const { abs, rel } = resolveInside(opts.cwd, "package.json");
      const next = withFakeDep(await readFile(abs, "utf8").catch(() => null));
      if (next !== null) {
        throwIfAborted(opts.signal);
        announce(abs, next);
        await writeFileAtomic(abs, next, "utf8");
        wrote(abs);
        if (!changed.includes(rel)) changed.push(rel);
        emit({ type: "file-changed", message: `Edited ${rel}`, file: rel });
      }
    }
    const { tag, edit } = first!;
    const rel = resolveInside(opts.cwd, target.file).rel;
    const what = styles.length
      ? `style ${styles.map(([k, v]) => `${k} ${v}`).join(", ")}`
      : `backgroundColor ${edit.backgroundColor}`;
    const more =
      targets.length > 1
        ? ` and ${targets.length - 1} more (${done.filter((d) => d !== `${rel}:${target.line}`).join(", ")})`
        : "";
    const summary =
      (task.direction ? `${task.direction.name}: ` : "") +
      `FakeAgent set data-inspa-edit="${edit.marker}" and ${what} on <${tag}> at ${rel}:${target.line}${more}` +
      // #207: the FakeAgent ignores history but reports how much it got, for tests.
      (stateDone.length ? `; and ${stateDone.join("; ")}` : "") +
      // #239: the sort it added (a behaviour change).
      (sorts ? ` and sorted overdue rows first in ${rel}` : "") +
      // #240: the tool calls it tried, and which the guard refused.
      (tried.length ? ` (tools: ${tried.join(", ")})` : "") +
      // #444: retries and "more like this" say so, for tests.
      (task.attempt && task.attempt > 1 ? ` (attempt ${task.attempt})` : "") +
      // #444: the check pass's retry says what it was sent back with.
      (task.check
        ? ` (after the check, ${task.check.findings.length} finding${task.check.findings.length === 1 ? "" : "s"}${checkFixed ? "" : ", ignored"})`
        : "") +
      (task.basedOn
        ? ` (like option ${task.basedOn.letter.toUpperCase()})`
        : "") +
      (task.history?.length
        ? ` (with ${task.history.length} earlier step${task.history.length === 1 ? "" : "s"})`
        : "") +
      // #269: likewise for reference images: it ignores them but says how many it received.
      (task.images?.length
        ? ` (with ${task.images.length} reference image${task.images.length === 1 ? "" : "s"})`
        : "") +
      // #738: a Figma link says where the frame was read from, and the inventory size it got.
      (task.figma
        ? ` (Figma frame ${task.figma.nodeId ?? task.figma.fileKey} via ${task.figma.mcp ? `MCP server ${task.figma.mcp.server}` : task.images?.length ? "image" : "link only"})`
        : "") +
      (task.components?.length
        ? ` (with ${task.componentsTotal ?? task.components.length} components)`
        : "") +
      // #296: an added asset is put on the element as data-inspa-asset="<path>".
      (task.asset ? ` and data-inspa-asset="${task.asset.path}"` : "") +
      // #736: an approved plan is followed as-is; it says how many steps and answers it got.
      (task.plan
        ? ` (following a ${task.plan.steps.length}-step plan${task.plan.answers?.length ? ` with ${task.plan.answers.length} answer${task.plan.answers.length === 1 ? "" : "s"}` : ""})`
        : "");
    emit({ type: "status", message: summary });
    return {
      changedFiles: [...changed].sort(),
      summary,
      headline: fakeHeadline(
        task,
        styles.length
          ? "Restyled the selected element"
          : "New background colour on the selected element",
      ),
      usage: { ...FAKE_USAGE },
    };
  }

  /**
   * Add variant (#455): adds `"<value>"` to the prop's union in the component file and appends
   * a copy of the base variant's CSS rules (`.btn--secondary` → `.btn--ghost`) to the first
   * stylesheet that has any. No union found → throws, so the edit fails visibly.
   */
  private async addVariant(
    task: EditTask,
    av: NonNullable<ReturnType<typeof parseAddVariant>>,
    opts: RunOptions,
  ): Promise<EditResult> {
    const emit = opts.onEvent ?? (() => {});
    const { abs, rel } = resolveInside(opts.cwd, av.file);
    const source = await readFile(abs, "utf8");
    const next = addUnionMember(source, av.prop, av.value);
    if (next === null)
      throw new Error(`FakeAgent: no string union for ${av.prop} in ${rel}`);
    const writes: Array<{ abs: string; rel: string; text: string }> = [
      { abs, rel, text: next },
    ];
    for (const sheet of av.stylesheets) {
      const s = resolveInside(opts.cwd, sheet);
      const css = copyVariantRules(
        await readFile(s.abs, "utf8"),
        av.base,
        av.value,
      );
      if (css !== null) {
        writes.push({ abs: s.abs, rel: s.rel, text: css });
        break;
      }
    }
    throwIfAborted(opts.signal);
    for (const w of writes) fakeGuestWrite(task, opts.cwd, w.abs);
    for (const w of writes) {
      opts.beforeWrite?.(w.abs, { text: w.text });
      await writeFileAtomic(w.abs, w.text, "utf8");
      opts.afterWrite?.(w.abs);
      emit({ type: "file-changed", message: `Edited ${w.rel}`, file: w.rel });
    }
    const styled = writes[1]
      ? ` and copied the ${av.base} styles in ${writes[1].rel}`
      : "";
    const summary = `FakeAgent added ${av.prop}="${av.value}" to <${av.component}> in ${rel}${styled}`;
    emit({ type: "status", message: summary });
    return {
      changedFiles: writes.map((w) => w.rel).sort(),
      summary,
      headline: fakeHeadline(
        task,
        `New ${av.value} variant of ${av.component}`,
      ),
      usage: { ...FAKE_USAGE },
    };
  }

  /** Answers with `fakePlanFor(n)` as JSON (wrapped in a sentence, like a real agent might). */
  async plan(req: PlanRequest, opts: RunOptions): Promise<string> {
    throwIfAborted(opts.signal);
    opts.onEvent?.({
      type: "status",
      message: `FakeAgent: planning ${req.n} directions`,
    });
    return `Here is the plan:\n${JSON.stringify({ directions: fakePlanFor(req.n) })}`;
  }

  /** Plan first (#736): answers with `fakeEditPlanFor(req)` as JSON, wrapped in a sentence. */
  async planEdit(req: EditPlanRequest, opts: RunOptions): Promise<string> {
    throwIfAborted(opts.signal);
    opts.onEvent?.({
      type: "status",
      message: "FakeAgent: planning the change",
    });
    return `Here's my plan before I edit anything:\n${JSON.stringify(fakeEditPlanFor(req))}`;
  }

  /** Open run (#1133): `fakeOpenPlan`'s plan as `PLAN:` lines (nothing at all when it finds no file). */
  async planOpen(
    task: EditTask,
    _prompt: string,
    opts: RunOptions,
  ): Promise<string> {
    throwIfAborted(opts.signal);
    opts.onEvent?.({
      type: "status",
      message: "FakeAgent: finding what to change",
    });
    const plan = fakeOpenPlan(task);
    return plan
      ? `Here's what I'll change:\n${formatOpenPlan(plan)}`
      : "I couldn't tell what to change.";
  }
}
