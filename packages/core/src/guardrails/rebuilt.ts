/**
 * Guardrail (#753): flag *rebuilt components*: added JSX lines that use a raw intrinsic
 * element (`<button>`, `<a>`, `<input>` …) when the project has a shared component that
 * wraps it (`Button`, `Link`, `Input` …). The engineer receiving the handoff would have to
 * swap the raw element for the component; this says so up front.
 *
 * `checkRebuilt` is pure (no fs, no git), like `checkDiff`: callers pass file contents before
 * and after the edit, and the components with their source. `componentsWithSource` reads the
 * project's components from disk for callers that have a root.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { discoverComponents, type InspaConfig } from "../context.js";
import { addedLines, type Finding } from "./offSystem.js";

/** Intrinsic elements a shared component can stand in for. */
export const WRAPPABLE_TAGS = ["button", "input", "select", "textarea", "a", "table", "dialog"] as const;
export type WrappableTag = (typeof WRAPPABLE_TAGS)[number];

/** Component names that stand for a tag even when their root JSX can't be read. */
const NAME_TAG: Readonly<Record<string, WrappableTag>> = {
  Button: "button",
  Link: "a",
  Input: "input",
  Select: "select",
  Textarea: "textarea",
  TextArea: "textarea",
  Table: "table",
  Dialog: "dialog",
};

export interface RebuiltComponent {
  /** Exported component name, e.g. `Button`. */
  name: string;
  /** Path of the component's file, in the same form as the keys of `after` (forward slashes). */
  file: string;
  /** The component file's contents, to read its returned root element. Optional. */
  source?: string;
}

export interface CheckRebuiltInput {
  before: Readonly<Record<string, string>>;
  after: Readonly<Record<string, string>>;
  components: readonly RebuiltComponent[];
}

/** Files whose JSX is checked. */
const JSX_FILE = /\.(tsx|jsx)$/;
const TEST_FILE = /\.(test|spec|stories)\.[jt]sx?$|(^|\/)__(tests|stories)__\//;
const RAW_TAG = new RegExp(`<(${WRAPPABLE_TAGS.join("|")})(?=[\\s/>]|$)`, "g");

/**
 * The intrinsic tag a component wraps: the first JSX element after a `return` / `=>` in
 * its source when that is a wrappable tag, else by name (`Button` ↔ button, `Link` ↔ a).
 */
export function wrappedTag(c: RebuiltComponent): WrappableTag | undefined {
  if (c.source) {
    const src = stripComments(c.source);
    // Start at the component's own declaration when the file has several exports.
    const decl = new RegExp(`(?:function|const|let)\\s+${c.name}\\b`).exec(src);
    const m = /(?:\breturn|=>)\s*\(?\s*<([a-z][a-z0-9]*)(?=[\s/>])/.exec(decl ? src.slice(decl.index) : src);
    const tag = m?.[1] as WrappableTag | undefined;
    if (tag && (WRAPPABLE_TAGS as readonly string[]).includes(tag)) return tag;
  }
  return NAME_TAG[c.name];
}

/** Rebuilt-component findings on added lines; sorted by file, then line. */
export function checkRebuilt({ before, after, components }: CheckRebuiltInput): Finding[] {
  const byTag = new Map<WrappableTag, RebuiltComponent[]>();
  for (const c of components) {
    const tag = wrappedTag(c);
    if (!tag) continue;
    const list = byTag.get(tag) ?? [];
    // Prefer the component whose name says what it is (`Button` over `IconButton`).
    if (NAME_TAG[c.name] === tag) list.unshift(c);
    else list.push(c);
    byTag.set(tag, list);
  }
  if (byTag.size === 0) return [];

  const findings: Finding[] = [];
  for (const rawFile of Object.keys(after).sort()) {
    const file = rawFile.replace(/\\/g, "/");
    if (!JSX_FILE.test(file) || TEST_FILE.test(file)) continue;
    const text = after[rawFile] ?? "";
    for (const { line, text: lineText } of addedLines(before[rawFile] ?? before[file], text)) {
      if (/^\s*(\/\/|\/?\*|\{\s*\/\*)/.test(lineText)) continue;
      // A wrapper forwarding its props (`<a {...props}>`) is building a component, not bypassing one.
      if (/\{\s*\.\.\.\s*[A-Za-z_$][\w$]*\s*\}/.test(lineText)) continue;
      const seen = new Set<string>();
      for (const m of lineText.matchAll(RAW_TAG)) {
        const tag = m[1] as WrappableTag;
        if (seen.has(tag)) continue;
        const comp = byTag.get(tag)?.find((c) => !ownFile(file, c.file));
        if (!comp) continue;
        seen.add(tag);
        findings.push({
          file,
          line,
          kind: "rebuilt-component",
          value: `<${tag}>`,
          suggestion: `<${comp.name}> (${comp.file})`,
        });
      }
    }
  }
  return findings;
}

/** The component's own file, or a file under its folder (the design system itself). */
function ownFile(file: string, componentFile: string): boolean {
  const c = componentFile.replace(/\\/g, "/");
  if (file === c) return true;
  const dir = path.posix.dirname(c);
  return dir !== "." && file.startsWith(`${dir}/`);
}

/** Blank out `/* … *\/` and `// …` comments (good enough for finding a returned tag). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/**
 * The project's shared components (as `discoverComponents` finds them) with their source,
 * file paths relative to `root`, or prefixed with `prefix` (e.g. the app folder inside a repo).
 */
export function componentsWithSource(root: string, config: InspaConfig = {}, prefix = ""): RebuiltComponent[] {
  const sources = new Map<string, string | undefined>();
  const out: RebuiltComponent[] = [];
  for (const c of discoverComponents(root, config)) {
    if (!sources.has(c.file)) {
      try {
        sources.set(c.file, readFileSync(path.join(root, c.file), "utf8"));
      } catch {
        sources.set(c.file, undefined);
      }
    }
    const source = sources.get(c.file);
    const file = prefix ? path.posix.join(prefix.replace(/\\/g, "/"), c.file) : c.file;
    out.push({ name: c.name, file, ...(source !== undefined ? { source } : {}) });
  }
  return out;
}

/** Merge findings from several checks into one list sorted by file, then line. */
export function sortFindings(findings: Finding[]): Finding[] {
  return findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}
