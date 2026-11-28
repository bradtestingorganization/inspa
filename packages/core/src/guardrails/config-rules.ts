/**
 * Team rules for the Design Check (#1496, the rest of #754): the `"check"` key of
 * `inspa.config.json`. This module is the only place that knows the format: it reads the file,
 * validates it and judges a finding. `applyRules` in ./rules.ts calls {@link judgeFinding}, and
 * every consumer (`inspa check`, the `check` hook, the check on each change, the handoff's
 * check, the live screen check) goes through `applyRules`, so they cannot disagree.
 *
 * ## Schema
 *
 *   {
 *     "check": {
 *       "rules":  { "spacing": "off", "radius": "error", "color": "warn" },
 *       "ignore": ["src/legacy/**", "src/vendor"],
 *       "allow":  [{ "kind": "color", "value": "#ff0", "note": "brand yellow, not a token yet" }]
 *     }
 *   }
 *
 * - `rules`: a level per kind. Kinds: {@link CHECK_KINDS}. Levels: `"off"` (never a finding),
 *   `"warn"`, `"error"`. A kind that is not named keeps its default ({@link DEFAULT_SEVERITY}:
 *   `color` is an error, every other kind a warning).
 * - `ignore`: globs of files that are never checked, relative to the folder the config file is
 *   in, with forward slashes. `*` stays inside one folder, `**` crosses folders, `?` is one
 *   character, `{a,b}` either alternative; a pattern without glob characters is that file or
 *   everything under that folder (the matcher is `matchesGlob` in ../designer-scope.ts).
 * - `allow`: values that are on purpose everywhere. `kind` and `value` are required, `note` is
 *   free text for the reader. Colours match by colour (`#ff0` = `#FFFF00` = `rgb(255, 255, 0)`),
 *   lengths by size (`13px` = `13` = `0.8125rem`), anything else by its text, ignoring case.
 * - All three keys are optional. Any other key under `check`, an unknown kind, a level that is not
 *   one of the three, or a glob that cannot match is an error that names the key.
 *
 * ## Where it is read from
 *
 * {@link loadCheckRules} starts at the project root and walks up, one folder at a time, to the
 * repository top (the folder with `.git`): the first `inspa.config.json` that has a `check` key
 * wins. So an app's own rules win over the workspace root's, and an app without rules of its own
 * uses the workspace root's. Rules files are not merged.
 *
 * ## A broken file
 *
 * Nothing here throws. {@link loadCheckRules} returns the defaults (no rules) together with
 * `errors`. `inspa check` turns the errors into exit code 2; everything that runs inside an edit
 * uses {@link checkRulesFor}, which reports the errors once per file and message and goes on with
 * the defaults.
 *
 * ## Order
 *
 * For one finding: an `ignore` glob, then `"off"` for its kind, then an `allow` entry; a finding
 * that is left takes the level set for its kind.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { matchesGlob } from "../designer-scope.js";
import { parseColor } from "./offSystem.js";
import { resolveConfigFile } from "../legacy-names.js";

/** The kinds a rule can name: core's `FindingKind`. */
export const CHECK_KINDS = ["color", "spacing", "font-size", "radius", "rebuilt-component", "client-boundary"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const RULE_LEVELS = ["off", "warn", "error"] as const;
export type RuleLevel = (typeof RULE_LEVELS)[number];
/** The level of a finding that counts. */
export type RuleSeverity = Exclude<RuleLevel, "off">;

/** What a kind is when the config says nothing about it. */
export const DEFAULT_SEVERITY: Readonly<Record<CheckKind, RuleSeverity>> = {
  color: "error",
  spacing: "warn",
  "font-size": "warn",
  radius: "warn",
  "rebuilt-component": "warn",
  "client-boundary": "warn",
};

export const CONFIG_FILE = "inspa.config.json";

export interface AllowedValue {
  kind: CheckKind;
  value: string;
  note?: string;
}

/** The validated `"check"` key. */
export interface CheckRules {
  rules: Partial<Record<CheckKind, RuleLevel>>;
  ignore: string[];
  allow: AllowedValue[];
}

/** No team rules: every kind at its default, nothing ignored, nothing allowed. */
export const NO_CHECK_RULES: CheckRules = Object.freeze({ rules: Object.freeze({}), ignore: Object.freeze([]) as unknown as string[], allow: Object.freeze([]) as unknown as AllowedValue[] });

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const show = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : v === undefined ? "nothing" : JSON.stringify(v) ?? String(v));
const oneOf = (list: readonly string[]) => list.map((x) => `"${x}"`).join(", ");

/** Why `glob` cannot be used, or undefined when it is fine. */
export function globProblem(glob: unknown): string | undefined {
  if (typeof glob !== "string" || !glob.trim()) return "must be a glob string like \"src/legacy/**\"";
  const g = glob.trim();
  if (g.includes("\\")) return `is a bad glob ${show(g)}: use forward slashes`;
  if (g.startsWith("!")) return `is a bad glob ${show(g)}: "!" is not supported, list only what to ignore`;
  if (g.startsWith("/") || /^[A-Za-z]:/.test(g)) return `is a bad glob ${show(g)}: write it relative to the folder ${CONFIG_FILE} is in`;
  if (g.split("/").includes("..")) return `is a bad glob ${show(g)}: ".." cannot leave the folder ${CONFIG_FILE} is in`;
  let depth = 0;
  for (const c of g) {
    if (c === "{") depth++;
    else if (c === "}" && --depth < 0) break;
  }
  if (depth !== 0) return `is a bad glob ${show(g)}: "{" and "}" do not match`;
  return undefined;
}

/**
 * Validate the value of the `"check"` key. Every problem is one plain sentence that starts with
 * the key (`"check.rules.spacng" is not a kind …`). With any error the rules are the defaults.
 */
export function parseCheckRules(raw: unknown): { rules: CheckRules; errors: string[] } {
  const errors: string[] = [];
  const out: CheckRules = { rules: {}, ignore: [], allow: [] };
  if (!isObject(raw)) return { rules: NO_CHECK_RULES, errors: [`"check" must be an object like { "rules": { "spacing": "warn" }, "ignore": ["src/legacy/**"] } (got ${show(raw)})`] };
  for (const key of Object.keys(raw)) {
    if (key !== "rules" && key !== "ignore" && key !== "allow") errors.push(`"check.${key}" is not a key the check knows (use "rules", "ignore" and "allow")`);
  }
  if (raw.rules !== undefined) {
    if (!isObject(raw.rules)) errors.push(`"check.rules" must be an object like { "spacing": "warn" } (got ${show(raw.rules)})`);
    else {
      for (const [kind, level] of Object.entries(raw.rules)) {
        if (!(CHECK_KINDS as readonly string[]).includes(kind)) errors.push(`"check.rules.${kind}" is not a kind the check knows (use ${oneOf(CHECK_KINDS)})`);
        else if (!(RULE_LEVELS as readonly unknown[]).includes(level)) errors.push(`"check.rules.${kind}" must be ${oneOf(RULE_LEVELS)} (got ${show(level)})`);
        else out.rules[kind as CheckKind] = level as RuleLevel;
      }
    }
  }
  if (raw.ignore !== undefined) {
    if (!Array.isArray(raw.ignore)) errors.push(`"check.ignore" must be an array of globs like ["src/legacy/**"] (got ${show(raw.ignore)})`);
    else {
      raw.ignore.forEach((glob: unknown, i) => {
        const problem = globProblem(glob);
        if (problem) errors.push(`"check.ignore[${i}]" ${problem}`);
        else out.ignore.push((glob as string).trim());
      });
    }
  }
  if (raw.allow !== undefined) {
    if (!Array.isArray(raw.allow)) errors.push(`"check.allow" must be an array of { "kind", "value", "note" } objects (got ${show(raw.allow)})`);
    else {
      raw.allow.forEach((entry: unknown, i) => {
        const at = `check.allow[${i}]`;
        if (!isObject(entry)) return void errors.push(`"${at}" must be an object like { "kind": "color", "value": "#ff0" } (got ${show(entry)})`);
        let ok = true;
        for (const key of Object.keys(entry)) {
          if (key !== "kind" && key !== "value" && key !== "note") ok = !errors.push(`"${at}.${key}" is not a key the check knows (use "kind", "value" and "note")`);
        }
        if (!(CHECK_KINDS as readonly unknown[]).includes(entry.kind)) ok = !errors.push(`"${at}.kind" is not a kind the check knows (use ${oneOf(CHECK_KINDS)}; got ${show(entry.kind)})`);
        if (typeof entry.value !== "string" || !entry.value.trim()) ok = !errors.push(`"${at}.value" must be the value as written, like "#ff0" or "13px" (got ${show(entry.value)})`);
        if (entry.note !== undefined && typeof entry.note !== "string") ok = !errors.push(`"${at}.note" must be text (got ${show(entry.note)})`);
        if (ok) out.allow.push({ kind: entry.kind as CheckKind, value: (entry.value as string).trim(), ...(typeof entry.note === "string" && entry.note.trim() ? { note: entry.note.trim() } : {}) });
      });
    }
  }
  return errors.length ? { rules: NO_CHECK_RULES, errors } : { rules: out, errors };
}

/** What {@link loadCheckRules} found for a project root. */
export interface LoadedCheckRules {
  /** The rules to apply: the file's, or the defaults when there is no file or it is broken. */
  rules: CheckRules;
  /** The project root that was asked about (absolute). */
  root: string;
  /** The config file the rules came from (absolute), when one with a `check` key was found. */
  file?: string;
  /** The folder of `file`: `ignore` globs are relative to it. */
  dir?: string;
  /** Problems with `file`, each naming the key. Not empty means `rules` are the defaults. */
  errors: string[];
}

/** How many folders above the root are looked at, at most. */
const MAX_UP = 40;

/**
 * The team rules for the project at `root`: its own `inspa.config.json`, else the nearest one
 * above it up to the repository top (the workspace root). Never throws.
 */
export function loadCheckRules(root: string): LoadedCheckRules {
  const start = path.resolve(root);
  const none: LoadedCheckRules = { rules: NO_CHECK_RULES, root: start, errors: [] };
  let dir = start;
  for (let i = 0; i <= MAX_UP; i++) {
    const file = resolveConfigFile(dir) ?? path.join(dir, CONFIG_FILE); // or the pre-rename name (#1641)
    let text: string | undefined;
    try {
      if (existsSync(file)) text = readFileSync(file, "utf8");
    } catch {
      text = undefined; // unreadable counts as not there
    }
    if (text !== undefined) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (e) {
        return { ...none, file, dir, errors: [`it is not valid JSON (${(e as Error).message})`] };
      }
      if (isObject(raw) && Object.prototype.hasOwnProperty.call(raw, "check")) {
        const { rules, errors } = parseCheckRules(raw.check);
        return { rules, root: start, file, dir, errors };
      }
    }
    let top: boolean;
    try {
      top = existsSync(path.join(dir, ".git"));
    } catch {
      top = true;
    }
    const up = path.dirname(dir);
    if (top || up === dir) break;
    dir = up;
  }
  return none;
}

/** One line for a broken rules file: `Invalid inspa.config.json: "check.rules.spacing" must be …`. */
export function checkRulesError(loaded: LoadedCheckRules): string | undefined {
  if (!loaded.errors.length) return undefined;
  const where = loaded.file ? path.relative(loaded.root, loaded.file).replace(/\\/g, "/") || CONFIG_FILE : CONFIG_FILE;
  return `Invalid ${where}: ${loaded.errors.join("; ")}`;
}

const reported = new Set<string>();

/**
 * The team rules for code that must not fail over them (an edit, the hook, the live check): a
 * broken file is reported once per file and message through `warn`, and the defaults are used.
 */
export function checkRulesFor(root: string, warn: (message: string) => void = (m) => console.warn(m)): LoadedCheckRules {
  let loaded: LoadedCheckRules;
  try {
    loaded = loadCheckRules(root);
  } catch (e) {
    loaded = { rules: NO_CHECK_RULES, root: path.resolve(root), errors: [(e as Error).message] };
  }
  const error = checkRulesError(loaded);
  if (error) {
    const key = `${loaded.file ?? loaded.root}\n${error}`;
    if (!reported.has(key)) {
      reported.add(key);
      try {
        warn(`inspa: ${error}. The design check is using its defaults until this is fixed.`);
      } catch {
        // a failing logger never fails the check
      }
    }
  }
  return loaded;
}

/** The rules as the editor is told about them (`POST /api/intentional/list`): the file, and the level of every kind. */
export interface CheckRulesSummary {
  /** The config file, relative to the project root (`inspa.config.json`, `../../inspa.config.json`). */
  file: string;
  levels: Record<CheckKind, RuleLevel>;
  /** Set when the file is broken; `levels` are then the defaults. */
  error?: string;
}

/** {@link CheckRulesSummary} for loaded rules, or undefined when no config file has a `check` key. */
export function summarizeCheckRules(loaded: LoadedCheckRules): CheckRulesSummary | undefined {
  if (!loaded.file) return undefined;
  const levels = Object.fromEntries(CHECK_KINDS.map((k) => [k, loaded.rules.rules[k] ?? DEFAULT_SEVERITY[k]])) as Record<CheckKind, RuleLevel>;
  const error = checkRulesError(loaded);
  return { file: path.relative(loaded.root, loaded.file).replace(/\\/g, "/"), levels, ...(error ? { error } : {}) };
}

/** Forget what {@link checkRulesFor} has reported (tests). */
export function resetCheckRulesReports(): void {
  reported.clear();
}

/** The level a finding of `kind` has when it counts (`"off"` is answered by {@link judgeFinding}). */
export function severityFor(rules: Pick<CheckRules, "rules"> | undefined, kind: string): RuleSeverity {
  const set = rules?.rules[kind as CheckKind];
  if (set === "warn" || set === "error") return set;
  return DEFAULT_SEVERITY[kind as CheckKind] ?? "warn";
}

const REM_PX = 16;

/** A value in a form that compares: `c:255,255,0`, `l:13`, or the trimmed lower-case text. */
function comparable(kind: string, value: string): string {
  const text = value.trim().toLowerCase();
  if (kind === "color") {
    const rgb = parseColor(text);
    if (rgb) return `c:${rgb.join(",")}`;
  } else {
    const m = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?$/.exec(text);
    if (m) return `l:${Number(m[1]) * (m[2] === "rem" ? REM_PX : 1)}`;
  }
  return `t:${text}`;
}

/** Is `value` of `kind` on the `allow` list? */
export function isAllowedValue(rules: Pick<CheckRules, "allow">, kind: string, value: string | undefined): boolean {
  if (!value?.trim() || !rules.allow.length) return false;
  const want = comparable(kind, value);
  return rules.allow.some((a) => a.kind === kind && comparable(kind, a.value) === want);
}

/** `file` as the config's globs see it: relative to the config's folder, or undefined when it is outside it. */
function configPath(loaded: LoadedCheckRules, file: string, base: string): string | undefined {
  const rel = path.relative(loaded.dir ?? loaded.root, path.resolve(base, file)).replace(/\\/g, "/");
  return rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel) ? undefined : rel;
}

/** What the team rules say about one finding. */
export type RuleVerdict =
  | { action: "keep"; severity: RuleSeverity }
  /** Not a finding: its file matches `ignore`, its kind is `"off"`, or its value is on the `allow` list. */
  | { action: "ignore" | "off" | "allow" };

/**
 * Judge one finding. `base` is the folder `finding.file` is relative to (default: the root the
 * rules were loaded for).
 */
export function judgeFinding(loaded: LoadedCheckRules | undefined, finding: { file: string; kind: string; value?: string }, base?: string): RuleVerdict {
  const rules = loaded?.rules;
  if (!loaded || !rules) return { action: "keep", severity: severityFor(undefined, finding.kind) };
  if (rules.ignore.length) {
    const rel = configPath(loaded, finding.file, base ?? loaded.root);
    if (rel !== undefined && rules.ignore.some((glob) => matchesGlob(rel, glob))) return { action: "ignore" };
  }
  if (rules.rules[finding.kind as CheckKind] === "off") return { action: "off" };
  if (isAllowedValue(rules, finding.kind, finding.value)) return { action: "allow" };
  return { action: "keep", severity: severityFor(rules, finding.kind) };
}
