/**
 * Set one string attribute (#505): write `alt` / `aria-label` (or any other string attribute) on
 * the selected host element's JSX as one deterministic code edit, no agent. The Accessibility
 * section's **Add label** uses it to turn a "Missing label" finding into a fix.
 *
 *   rewriteAttr(code, "src/Toolbar.tsx", { line: 8, column: 7 }, "aria-label", "Delete")
 *     `<button className="icon" onClick={remove}>` → `<button className="icon" onClick={remove} aria-label="Delete">`
 *
 * - **Add**: the attribute goes after the last one (its own line when the attributes are one per
 *   line), self-closing (`<img … />`) and children forms alike. It reuses Instance props' splice
 *   (`edit/props.ts`), so formatting, comments and the rest of the file stay byte for byte.
 * - **Replace**: a string literal (`aria-label="x"`, `aria-label={"x"}`) gets the new text, same quotes.
 * - **Refuse**: an attribute written as an expression (`aria-label={t("delete")}`) or a bare/boolean
 *   one is never overwritten silently (`expression`). A file under `node_modules` is never edited
 *   (`dependency`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { PropEditError, readJsxProps, rewriteJsxProp, type JsxPropInfo } from "./props.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type SetAttrRefusal = "not-found" | "invalid" | "unchanged" | "expression" | "dependency" | "stale";

/** Thrown when the attribute can't be set in place; `reason` says why. Nothing changes. */
export class SetAttrError extends Error {
  readonly reason: SetAttrRefusal;
  constructor(reason: SetAttrRefusal, message: string) {
    super(message);
    this.name = "SetAttrError";
    this.reason = reason;
  }
}

/** The attributes Add label writes. */
export type LabelAttr = "alt" | "aria-label";

/** `alt` on an `<img>`, `aria-label` on everything else (buttons, links, inputs, other roles). */
export function labelAttrFor(tag: string): LabelAttr {
  return tag.toLowerCase() === "img" ? "alt" : "aria-label";
}

const ATTR_NAME = /^[A-Za-z_$][\w$-]*(?::[A-Za-z_$][\w$-]*)?$/;

/** Is `file` (root-relative) inside a dependency? */
export function isDependencyFile(file: string): boolean {
  return /(^|[\\/])node_modules[\\/]/.test(file);
}

export interface AttrTarget {
  line: number;
  column: number;
}

/** What the element has now, and whether the attribute can be written. */
export interface AttrInfo {
  /** The tag as written, e.g. `button` or `IconButton`. */
  tag: string;
  name: string;
  /** The attribute as written now (the last one, as React uses), or undefined when it isn't set. */
  current?: Pick<JsxPropInfo, "kind" | "value">;
  /** False when the attribute is an expression (or the file is a dependency); `reason` says why. */
  editable: boolean;
  reason?: string;
  /** Text to offer: from an icon child's name (`TrashIcon` → "Delete") or an image's file name. */
  suggestion?: string;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof PropEditError) throw new SetAttrError(e.reason, e.message);
    throw e;
  }
}

function expressionReason(name: string, value: string): string {
  const shown = value.length > 40 ? `${value.slice(0, 37)}…` : value;
  return `${name} is computed in the code (\`{${shown}}\`), so Inspa won't overwrite it. Change it in the code or ask the agent.`;
}

/** Read the attribute `name` on the element at `target`, plus a suggested label. */
export function readAttr(code: string, file: string, target: AttrTarget, name: string): AttrInfo {
  if (!ATTR_NAME.test(name)) throw new SetAttrError("invalid", `\`${name}\` isn't a valid attribute name.`);
  const info = wrap(() => readJsxProps(code, file, target.line, target.column));
  const cur = info.props.find((p) => p.name === name);
  const suggestion = suggestLabelAt(code, file, target);
  const base: AttrInfo = {
    tag: info.tag,
    name,
    editable: true,
    ...(cur ? { current: { kind: cur.kind, value: cur.value } } : {}),
    ...(suggestion ? { suggestion } : {}),
  };
  if (isDependencyFile(file)) return { ...base, editable: false, reason: `This element comes from ${file}; Inspa doesn't edit dependencies.` };
  if (cur && cur.kind !== "string") return { ...base, editable: false, reason: expressionReason(name, cur.value) };
  return base;
}

/**
 * Set string attribute `name` to `value` on the element at `target` (1-based) and return the new
 * file text. Throws {@link SetAttrError} (`not-found`, `invalid`, `unchanged`, `expression`).
 */
export function rewriteAttr(code: string, file: string, target: AttrTarget, name: string, value: string): string {
  if (!ATTR_NAME.test(name)) throw new SetAttrError("invalid", `\`${name}\` isn't a valid attribute name.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new SetAttrError("invalid", `Type the ${name} text first.`);
  const info = wrap(() => readJsxProps(code, file, target.line, target.column));
  const cur = info.props.find((p) => p.name === name);
  if (cur && cur.kind !== "string") throw new SetAttrError("expression", expressionReason(name, cur.value));
  return wrap(() => rewriteJsxProp(code, file, target.line, target.column, name, { kind: "string", value: text }));
}

// ---------------------------------------------------------------------------------------------
// Suggestions

/** Icon words → the action they usually mean. */
const ICON_WORDS: Record<string, string> = {
  trash: "Delete",
  bin: "Delete",
  delete: "Delete",
  remove: "Remove",
  x: "Close",
  close: "Close",
  cross: "Close",
  xmark: "Close",
  plus: "Add",
  add: "Add",
  pencil: "Edit",
  pen: "Edit",
  edit: "Edit",
  search: "Search",
  magnifying: "Search",
  magnifier: "Search",
  menu: "Menu",
  hamburger: "Menu",
  bars: "Menu",
  gear: "Settings",
  cog: "Settings",
  settings: "Settings",
  download: "Download",
  upload: "Upload",
  copy: "Copy",
  clipboard: "Copy",
  share: "Share",
  filter: "Filter",
  refresh: "Refresh",
  reload: "Refresh",
  dots: "More options",
  ellipsis: "More options",
  more: "More options",
  kebab: "More options",
  check: "Confirm",
  info: "Information",
  help: "Help",
  question: "Help",
  bell: "Notifications",
  user: "Account",
  home: "Home",
  mail: "Email",
  envelope: "Email",
  heart: "Like",
  star: "Favourite",
  print: "Print",
  printer: "Print",
  calendar: "Calendar",
  save: "Save",
  send: "Send",
  play: "Play",
  pause: "Pause",
  logout: "Log out",
  login: "Log in",
};
/** Directional icons: `ChevronLeft` → "Back". */
const DIRECTION: Record<string, string> = { left: "Back", right: "Next", up: "Move up", down: "Move down" };
const ICON_NOISE = new Set([
  "icon",
  "outline",
  "outlined",
  "solid",
  "filled",
  "fill",
  "mini",
  "micro",
  "round",
  "rounded",
  "sharp",
  "line",
  "svg",
  "img",
  "image",
]);
/** react-icons' library prefixes (`FiTrash2`, `MdDelete`). */
const LIB_PREFIX = /^(Fi|Md|Hi|Ai|Bs|Fa|Io|Ri|Tb|Lu|Bi|Gi|Go|Ci|Pi|Si|Vsc|Gr|Im|Wi|Cg|Rx)(?=[A-Z])/;

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}

function sentence(ws: string[]): string | undefined {
  if (!ws.length) return undefined;
  const s = ws.join(" ");
  return s[0]!.toUpperCase() + s.slice(1);
}

/** `TrashIcon` → "Delete", `ChevronLeftIcon` → "Back", `FiDownloadCloud` → "Download", `StarburstIcon` → "Starburst". */
export function iconLabel(component: string): string | undefined {
  const last = component.split(".").pop() ?? component;
  const ws = words(last.replace(LIB_PREFIX, "")).filter((w) => !ICON_NOISE.has(w));
  for (const w of ws) if (ICON_WORDS[w]) return ICON_WORDS[w];
  if (ws.some((w) => ["chevron", "arrow", "caret"].includes(w))) {
    for (const w of ws) if (DIRECTION[w]) return DIRECTION[w];
  }
  return sentence(ws);
}

/** `src/assets/team-photo@2x.png` → "Team photo"; `logoUrl` → "Logo". */
export function fileLabel(ref: string): string | undefined {
  const base = path.posix.basename(ref.replace(/\\/g, "/").replace(/[?#].*$/, "")).replace(/\.[^.]+$/, "");
  const ws = words(base.replace(/@\dx$/, "").replace(/Url$/, "")).filter((w) => !["img", "image", "icon", "url", "src"].includes(w));
  return sentence(ws);
}

function isIconTag(tag: string): boolean {
  const last = tag.split(".").pop() ?? tag;
  return /^[A-Z]/.test(last) && (/Icon/.test(tag) || LIB_PREFIX.test(last));
}

/** The suggestion for the element at `target`, or undefined when nothing is obvious. */
export function suggestLabelAt(code: string, file: string, target: AttrTarget): string | undefined {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el) return undefined;
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  // A `title` already written as text is the best hint.
  for (const p of open.attributes.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText(sf) === "title" && p.initializer && ts.isStringLiteral(p.initializer) && p.initializer.text.trim()) {
      return p.initializer.text.trim();
    }
  }
  if (tag === "img") {
    for (const p of open.attributes.properties) {
      if (!ts.isJsxAttribute(p) || p.name.getText(sf) !== "src" || !p.initializer) continue;
      const init = p.initializer;
      if (ts.isStringLiteral(init)) return fileLabel(init.text);
      const e = ts.isJsxExpression(init) ? init.expression : undefined;
      if (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))) return fileLabel(e.text);
      if (e && ts.isIdentifier(e)) {
        for (const st of sf.statements) {
          if (ts.isImportDeclaration(st) && st.importClause?.name?.text === e.text && ts.isStringLiteral(st.moduleSpecifier))
            return fileLabel(st.moduleSpecifier.text);
        }
        return fileLabel(e.text);
      }
    }
    return undefined;
  }
  // The first icon component inside it (children, or an `icon={<TrashIcon />}` prop).
  let icon: string | undefined;
  const visit = (n: ts.Node): void => {
    if (icon) return;
    if (n !== el && (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n))) {
      const t = n.tagName.getText(sf);
      if (isIconTag(t)) {
        icon = t;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(el, visit);
  if (icon) return iconLabel(icon);
  // An icon component itself (`<TrashIcon aria-hidden={false} />`).
  if (isIconTag(tag)) return iconLabel(tag);
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// On disk

export interface SetAttrRequest {
  /** The element, `file:line:col` (its `data-inspa-src`, or a call site's `data-inspa-usage`). */
  target: string;
  name: string;
  value: string;
  /** The value the designer saw (`current.value`), or null for "not set": refuses `stale` when the code moved on. */
  expect?: string | null;
}

export interface SetAttrResult {
  /** Root-relative file that changed. */
  file: string;
  /** The element (`file:line:col`); adding an attribute doesn't move its start. */
  src: string;
  tag: string;
  name: string;
  value: string;
  /** The string it had before, when it had one. */
  old?: string;
  files: string[];
  diff: FileDiff;
}

/** The step's line in History: `Added aria-label "Delete" to <button>` / `Changed alt to "Team photo" on <img>`. */
export function setAttrStepPrompt(r: Pick<SetAttrResult, "tag" | "name" | "value" | "old">): string {
  return r.old === undefined ? `Added ${r.name} ${JSON.stringify(r.value)} to <${r.tag}>` : `Changed ${r.name} to ${JSON.stringify(r.value)} on <${r.tag}>`;
}

/** Read the attribute from disk (the GET behind Add label). */
export async function inspectAttr(root: string, target: string, name: string): Promise<AttrInfo & { file: string; src: string }> {
  let loc;
  try {
    loc = resolveSource(root, target);
  } catch (e) {
    throw new SetAttrError("invalid", (e as Error).message);
  }
  const code = await readResolved(loc).catch(() => {
    throw new SetAttrError("not-found", `${loc.file} doesn't exist.`);
  });
  return { ...readAttr(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, name), file: loc.file, src: target };
}

/** Set the attribute on disk. A refusal changes nothing. */
export async function setAttrOnDisk(root: string, req: SetAttrRequest): Promise<SetAttrResult> {
  let loc;
  try {
    loc = resolveSource(root, req.target);
  } catch (e) {
    throw new SetAttrError("invalid", (e as Error).message);
  }
  if (isDependencyFile(loc.file)) throw new SetAttrError("dependency", `This element comes from ${loc.file}; Inspa doesn't edit dependencies.`);
  let abs: string;
  try {
    abs = resolveInsideRoot(root, loc.file);
  } catch {
    throw new SetAttrError("invalid", `${loc.file} is outside the project.`);
  }
  const code = await readResolved(loc).catch(() => {
    throw new SetAttrError("not-found", `${loc.file} doesn't exist.`);
  });
  const target = { line: loc.line, column: loc.column ?? 1 };
  const info = wrap(() => readJsxProps(code, loc.file, target.line, target.column));
  const cur = info.props.find((p) => p.name === req.name);
  if (req.expect !== undefined && (req.expect === null ? cur !== undefined : cur?.value !== req.expect)) {
    throw new SetAttrError("stale", `${req.name} in the code no longer matches the page; reload the app and try again.`);
  }
  const after = rewriteAttr(code, loc.file, target, req.name, req.value);
  assertInDesignerScope(root, [abs]);
  commitSource(loc, after, true);
  const dir = await mkdtemp(join(tmpdir(), "inspa-attr-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(after));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    src: req.target,
    tag: info.tag,
    name: req.name,
    value: req.value.replace(/\s+/g, " ").trim(),
    ...(cur?.kind === "string" ? { old: cur.value } : {}),
    files: [loc.file],
    diff,
  };
}
